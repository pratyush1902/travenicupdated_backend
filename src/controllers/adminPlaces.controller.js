const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const logger = require('../utils/logger');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const {
  EMPTY_PLACE_CSV_TEMPLATE,
  SPOT_AUDIT_CSV_HEADERS,
  WEEKDAY_KEYS,
  VALID_PLACE_CATEGORIES,
  isValidCoordPair,
  computeDestinationCenters,
  serializeCsv,
  extractWeeklyHoursFromInput,
  findDuplicateMatches,
  validatePlacesCsv,
  auditTravelSpotRecord,
  validateAndPrepareSpotAuditCsv,
  hasOpeningHoursData,
} = require('../utils/placesCsv');

function getSixMonthsAgoDate(now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - (VTM_LIVE_CONFIG.verifiedStaleMonths || 6));
  return cutoff;
}

function normalizeDietTagsInput(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/[,|;]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  }
  return [];
}

/**
 * GET /admin/places
 */
async function getAdminPlaces(req, res) {
  try {
    const { category, destinationId, filter, search } = req.query || {};
    const where = {};
    if (category && VALID_PLACE_CATEGORIES.has(String(category).toLowerCase())) {
      where.category = String(category).toLowerCase();
    }
    if (destinationId) {
      where.destinationId = String(destinationId);
    }
    if (search && String(search).trim()) {
      where.name = { contains: String(search).trim(), mode: 'insensitive' };
    }

    const places = await prisma.place.findMany({
      where,
      include: {
        destination: { select: { id: true, name: true } },
        zone: { select: { id: true, name: true } },
      },
      orderBy: [{ updatedAt: 'desc' }],
    });

    const sixMonthsCutoff = getSixMonthsAgoDate();
    const enriched = places.map((p) => {
      const missingHours = !hasOpeningHoursData(p);
      const staleVerification = !p.verifiedAt || new Date(p.verifiedAt) < sixMonthsCutoff;
      const invalidCoords = !isValidCoordPair(p.latitude, p.longitude);
      return {
        ...p,
        missingHours,
        staleVerification,
        invalidCoords,
        needsAttention: missingHours || staleVerification || invalidCoords,
      };
    });

    const summary = {
      total: enriched.length,
      activeCount: enriched.filter((p) => p.isActive).length,
      missingHoursCount: enriched.filter((p) => p.missingHours).length,
      staleVerificationCount: enriched.filter((p) => p.staleVerification).length,
      needsAttentionCount: enriched.filter((p) => p.needsAttention).length,
    };

    let filtered = enriched;
    if (filter === 'needs_attention') {
      filtered = enriched.filter((p) => p.needsAttention);
    } else if (filter === 'missing_hours') {
      filtered = enriched.filter((p) => p.missingHours);
    } else if (filter === 'stale_verification') {
      filtered = enriched.filter((p) => p.staleVerification);
    }

    return res.status(200).json({ summary, places: filtered });
  } catch (err) {
    logger.error('getAdminPlaces error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to load verified places.' });
  }
}

/**
 * POST /admin/places/check-duplicate
 */
async function checkDuplicatePlace(req, res) {
  try {
    const { name, category, destinationId, latitude, longitude, excludeId = null } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(200).json({ hasDuplicates: false, duplicates: [] });
    }

    const existing = await prisma.place.findMany({
      where: category && VALID_PLACE_CATEGORIES.has(String(category).toLowerCase())
        ? { category: String(category).toLowerCase() }
        : undefined,
      select: { id: true, name: true, category: true, destinationId: true, latitude: true, longitude: true, address: true },
    });

    const duplicates = findDuplicateMatches({
      name: String(name),
      category: category ? String(category).toLowerCase() : null,
      destinationId: destinationId || null,
      latitude: typeof latitude === 'number' ? latitude : Number.parseFloat(latitude),
      longitude: typeof longitude === 'number' ? longitude : Number.parseFloat(longitude),
      excludeId,
      existingPlaces: existing,
    });

    return res.status(200).json({ hasDuplicates: duplicates.length > 0, duplicates });
  } catch (err) {
    logger.error('checkDuplicatePlace error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Duplicate check failed.' });
  }
}

/**
 * POST /admin/places
 */
async function createAdminPlace(req, res) {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const category = String(body.category || '').toLowerCase();
    const destinationId = String(body.destinationId || '').trim();
    const latitude = typeof body.latitude === 'number' ? body.latitude : Number.parseFloat(body.latitude);
    const longitude = typeof body.longitude === 'number' ? body.longitude : Number.parseFloat(body.longitude);

    if (!name) return res.status(400).json({ error: 'Place name is required.' });
    if (!VALID_PLACE_CATEGORIES.has(category)) {
      return res.status(400).json({ error: `Invalid category. Allowed: ${[...VALID_PLACE_CATEGORIES].join(', ')}` });
    }
    if (!destinationId) return res.status(400).json({ error: 'Destination is required.' });
    if (!isValidCoordPair(latitude, longitude)) {
      return res.status(400).json({ error: 'Valid non-zero latitude and longitude are required.' });
    }

    const hoursRes = extractWeeklyHoursFromInput(body);
    if (hoursRes.error) return res.status(400).json({ error: hoursRes.error });

    if (!body.confirmDuplicate) {
      const existing = await prisma.place.findMany({
        where: { category },
        select: { id: true, name: true, category: true, destinationId: true, latitude: true, longitude: true, address: true },
      });
      const duplicates = findDuplicateMatches({
        name,
        category,
        destinationId,
        latitude,
        longitude,
        existingPlaces: existing,
      });
      if (duplicates.length > 0) {
        return res.status(409).json({
          error: 'Potential duplicate place detected. Review existing matches or confirm creation.',
          code: 'DUPLICATE_PLACE',
          duplicates,
        });
      }
    }

    const priceForOne =
      body.priceForOne === '' || body.priceForOne === null || body.priceForOne === undefined
        ? null
        : Number.parseInt(body.priceForOne, 10);
    if (priceForOne !== null && (!Number.isFinite(priceForOne) || priceForOne < 0)) {
      return res.status(400).json({ error: 'priceForOne must be a non-negative integer.' });
    }

    const verifiedAt = body.verifiedAt ? new Date(body.verifiedAt) : (body.markVerifiedNow ? new Date() : null);
    if (verifiedAt && Number.isNaN(verifiedAt.getTime())) {
      return res.status(400).json({ error: 'Invalid verifiedAt date.' });
    }

    const created = await prisma.place.create({
      data: {
        name,
        category,
        destinationId,
        zoneId: body.zoneId ? String(body.zoneId) : null,
        latitude,
        longitude,
        address: body.address ? String(body.address).trim() : null,
        phone: body.phone ? String(body.phone).trim().slice(0, 40) : null,
        openingHours: hoursRes.openingHours,
        open24Hours: Boolean(body.open24Hours),
        priceForOne,
        dietTags: normalizeDietTagsInput(body.dietTags),
        source: body.source ? String(body.source).trim().slice(0, 60) : 'manual',
        verifiedAt,
        isActive: body.isActive !== false,
      },
      include: {
        destination: { select: { id: true, name: true } },
        zone: { select: { id: true, name: true } },
      },
    });

    return res.status(201).json({ place: created });
  } catch (err) {
    logger.error('createAdminPlace error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to create place.' });
  }
}

/**
 * PATCH /admin/places/:id
 */
async function updateAdminPlace(req, res) {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const existingPlace = await prisma.place.findUnique({ where: { id } });
    if (!existingPlace) return res.status(404).json({ error: 'Place not found.' });

    const data = {};
    if (body.name !== undefined) {
      const cleanName = String(body.name).trim();
      if (!cleanName) return res.status(400).json({ error: 'Name cannot be empty.' });
      data.name = cleanName;
    }
    if (body.category !== undefined) {
      const cat = String(body.category).toLowerCase();
      if (!VALID_PLACE_CATEGORIES.has(cat)) {
        return res.status(400).json({ error: 'Invalid category.' });
      }
      data.category = cat;
    }
    if (body.destinationId !== undefined) data.destinationId = String(body.destinationId);
    if (body.zoneId !== undefined) data.zoneId = body.zoneId ? String(body.zoneId) : null;

    if (body.latitude !== undefined || body.longitude !== undefined) {
      const lat = body.latitude !== undefined ? Number.parseFloat(body.latitude) : existingPlace.latitude;
      const lng = body.longitude !== undefined ? Number.parseFloat(body.longitude) : existingPlace.longitude;
      if (!isValidCoordPair(lat, lng)) {
        return res.status(400).json({ error: 'Valid non-zero latitude and longitude are required.' });
      }
      data.latitude = lat;
      data.longitude = lng;
    }

    if (body.openingHours !== undefined || ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].some((d) => body[d] !== undefined)) {
      const hoursRes = extractWeeklyHoursFromInput(body);
      if (hoursRes.error) return res.status(400).json({ error: hoursRes.error });
      data.openingHours = hoursRes.openingHours;
    }

    if (body.open24Hours !== undefined) data.open24Hours = Boolean(body.open24Hours);
    if (body.address !== undefined) data.address = body.address ? String(body.address).trim() : null;
    if (body.phone !== undefined) data.phone = body.phone ? String(body.phone).trim().slice(0, 40) : null;
    if (body.priceForOne !== undefined) {
      data.priceForOne = body.priceForOne === '' || body.priceForOne === null ? null : Number.parseInt(body.priceForOne, 10);
      if (data.priceForOne !== null && (!Number.isFinite(data.priceForOne) || data.priceForOne < 0)) {
        return res.status(400).json({ error: 'priceForOne must be a non-negative integer.' });
      }
    }
    if (body.dietTags !== undefined) data.dietTags = normalizeDietTagsInput(body.dietTags);
    if (body.source !== undefined) data.source = String(body.source || 'manual').trim().slice(0, 60);
    if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);
    if (body.verifiedAt !== undefined) {
      if (!body.verifiedAt) {
        data.verifiedAt = null;
      } else {
        const d = new Date(body.verifiedAt);
        if (Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid verifiedAt date.' });
        data.verifiedAt = d;
      }
    }
    if (body.markVerifiedNow) data.verifiedAt = new Date();

    const updated = await prisma.place.update({
      where: { id },
      data,
      include: {
        destination: { select: { id: true, name: true } },
        zone: { select: { id: true, name: true } },
      },
    });

    return res.status(200).json({ place: updated });
  } catch (err) {
    logger.error('updateAdminPlace error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to update place.' });
  }
}

/**
 * POST /admin/places/:id/verify
 */
async function verifyAdminPlace(req, res) {
  try {
    const { id } = req.params;
    const updated = await prisma.place.update({
      where: { id },
      data: { verifiedAt: new Date() },
      include: {
        destination: { select: { id: true, name: true } },
        zone: { select: { id: true, name: true } },
      },
    });
    return res.status(200).json({ place: updated });
  } catch (err) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Place not found.' });
    logger.error('verifyAdminPlace error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to mark place as verified.' });
  }
}

/**
 * DELETE /admin/places/:id
 */
async function deleteAdminPlace(req, res) {
  try {
    const { id } = req.params;
    await prisma.place.delete({ where: { id } });
    return res.status(200).json({ deleted: true });
  } catch (err) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Place not found.' });
    logger.error('deleteAdminPlace error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to delete place.' });
  }
}

/**
 * GET /admin/places/csv-template
 */
function getPlaceCsvTemplate(req, res) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="travenic-places-template.csv"');
  return res.status(200).send(EMPTY_PLACE_CSV_TEMPLATE);
}

/**
 * POST /admin/places/import-csv
 * Supports `dryRun: true` (validation + duplicate preview, zero DB writes) and `dryRun: false` (commit valid rows).
 */
async function importPlacesCsv(req, res) {
  try {
    const { csvText = '', dryRun = true, skipDuplicates = true } = req.body || {};
    if (!csvText || !String(csvText).trim()) {
      return res.status(400).json({ error: 'csvText is required.' });
    }

    const [destinations, zones, existingPlaces, existingSpots] = await Promise.all([
      prisma.destination.findMany({ select: { id: true, name: true } }),
      prisma.zone.findMany({ select: { id: true, name: true, destinationId: true } }),
      prisma.place.findMany({
        select: { id: true, name: true, category: true, destinationId: true, latitude: true, longitude: true, address: true },
      }),
      prisma.travelSpot.findMany({
        select: { destinationId: true, latitude: true, longitude: true },
      }),
    ]);

    const destinationCenters = computeDestinationCenters(existingSpots, existingPlaces);

    const validation = validatePlacesCsv({
      csvText: String(csvText),
      destinations,
      zones,
      existingPlaces,
      destinationCenters,
    });

    if (!validation.ok) {
      return res.status(400).json(validation);
    }

    if (dryRun !== false) {
      return res.status(200).json({
        dryRun: true,
        ...validation,
      });
    }

    const rowsToInsert = validation.rows.filter((r) => {
      if (r.status === 'error') return false;
      if (r.status === 'duplicate' && skipDuplicates !== false) return false;
      return Boolean(r.normalized);
    });

    const createdIds = [];
    if (rowsToInsert.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const r of rowsToInsert) {
          const created = await tx.place.create({
            data: r.normalized,
            select: { id: true },
          });
          createdIds.push(created.id);
        }
      });
    }

    return res.status(200).json({
      dryRun: false,
      totalRows: validation.totalRows,
      insertedCount: createdIds.length,
      skippedDuplicates: validation.duplicateCount,
      errorCount: validation.errorCount,
      warningCount: validation.warningCount,
      rows: validation.rows,
    });
  } catch (err) {
    logger.error('importPlacesCsv error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to import places CSV.' });
  }
}

/**
 * GET /admin/places/demand-gaps
 * Aggregates no-result searches by category + destination ONLY (zero coordinates).
 */
async function getPlaceDemandGaps(req, res) {
  try {
    const events = await prisma.analyticsEvent.findMany({
      where: { eventType: 'nearby_search_no_results' },
      select: { metadata: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });

    const grouped = new Map();
    for (const ev of events) {
      const meta = ev.metadata || {};
      const category = String(meta.category || 'unknown');
      const destinationId = meta.destinationId || null;
      const destinationName = String(meta.destinationName || 'Unknown');
      const key = `${category}::${destinationId || destinationName.toLowerCase()}`;

      const prev = grouped.get(key);
      if (prev) {
        prev.count += 1;
        if (ev.createdAt > prev.lastSearchedAt) prev.lastSearchedAt = ev.createdAt;
      } else {
        grouped.set(key, {
          category,
          destinationId,
          destinationName,
          count: 1,
          lastSearchedAt: ev.createdAt,
        });
      }
    }

    const gaps = [...grouped.values()].sort((a, b) => b.count - a.count);
    return res.status(200).json({
      totalNoResultSearches: events.length,
      gaps,
    });
  } catch (err) {
    logger.error('getPlaceDemandGaps error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to load no-result demand gaps.' });
  }
}

/**
 * GET /admin/spots/export-audit-csv
 * Exports existing TravelSpots with missing/suspicious coords (checked against own destination),
 * missing opening hours, or missing closed days. Strictly preserves blank values without guessing.
 */
async function exportSpotsAuditCsv(req, res) {
  try {
    const spots = await prisma.travelSpot.findMany({
      include: {
        destination: { select: { name: true } },
        zone: { select: { name: true } },
      },
      orderBy: [{ destination: { name: 'asc' } }, { name: 'asc' }],
    });

    const destinationCenters = computeDestinationCenters(spots);
    const reasonCounts = {};
    const destCounts = {};
    const auditRows = [];

    for (const s of spots) {
      const issues = auditTravelSpotRecord(s, destinationCenters.get(s.destinationId) || null);
      if (issues.length === 0) continue;

      for (const issue of issues) {
        reasonCounts[issue] = (reasonCounts[issue] || 0) + 1;
      }
      const destName = s.destination?.name || 'Unknown';
      destCounts[destName] = (destCounts[destName] || 0) + 1;

      const weekly = s.openingHours && typeof s.openingHours === 'object' && !Array.isArray(s.openingHours) ? s.openingHours : {};
      const row = {
        id: s.id,
        name: s.name,
        type: s.type,
        destination: s.destination?.name || '',
        zone: s.zone?.name || '',
        latitude: s.latitude === null || s.latitude === undefined ? '' : s.latitude,
        longitude: s.longitude === null || s.longitude === undefined ? '' : s.longitude,
        openingTime: s.openingTime || '',
        closingTime: s.closingTime || '',
        open_24_hours: s.open24Hours ? 'true' : '',
        closedDays: Array.isArray(s.closedDays) && s.closedDays.length > 0 ? s.closedDays.join('|') : '',
        issues: issues.join('; '),
      };
      for (const d of WEEKDAY_KEYS) {
        row[d] = weekly[d] || '';
      }
      auditRows.push(row);
    }

    if (req.query?.format === 'json') {
      return res.status(200).json({
        totalSpots: spots.length,
        flaggedCount: auditRows.length,
        reasonCounts,
        destCounts,
        spots: auditRows,
      });
    }

    const csv = serializeCsv(SPOT_AUDIT_CSV_HEADERS, auditRows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="travel-spots-audit.csv"');
    return res.status(200).send(csv);
  } catch (err) {
    logger.error('exportSpotsAuditCsv error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to export spot audit CSV.' });
  }
}

/**
 * POST /admin/spots/import-csv
 * Imports audited TravelSpot CSV matched strictly by `id`.
 * Blank cells NEVER erase existing DB fields. Supports dryRun + before/after diff preview.
 */
async function importSpotsAuditCsv(req, res) {
  try {
    const { csvText = '', dryRun = true } = req.body || {};
    if (!csvText || !String(csvText).trim()) {
      return res.status(400).json({ error: 'csvText is required.' });
    }

    const existingSpots = await prisma.travelSpot.findMany({
      include: { destination: { select: { name: true } } },
    });

    const preview = validateAndPrepareSpotAuditCsv({
      csvText: String(csvText),
      existingSpots,
      destinationCenters: computeDestinationCenters(existingSpots),
    });

    if (!preview.ok) {
      return res.status(400).json(preview);
    }

    if (dryRun !== false) {
      return res.status(200).json({
        dryRun: true,
        ...preview,
      });
    }

    const rowsToUpdate = preview.rows.filter((r) => r.status === 'valid' && r.updateData);
    if (rowsToUpdate.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const r of rowsToUpdate) {
          await tx.travelSpot.update({
            where: { id: r.id },
            data: r.updateData,
          });
        }
      });
    }

    return res.status(200).json({
      dryRun: false,
      totalRows: preview.totalRows,
      updatedCount: rowsToUpdate.length,
      unchangedCount: preview.unchangedCount,
      errorCount: preview.errorCount,
      rows: preview.rows,
    });
  } catch (err) {
    logger.error('importSpotsAuditCsv error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to import TravelSpot CSV.' });
  }
}

module.exports = {
  getAdminPlaces,
  checkDuplicatePlace,
  createAdminPlace,
  updateAdminPlace,
  verifyAdminPlace,
  deleteAdminPlace,
  getPlaceCsvTemplate,
  importPlacesCsv,
  getPlaceDemandGaps,
  exportSpotsAuditCsv,
  importSpotsAuditCsv,
};
