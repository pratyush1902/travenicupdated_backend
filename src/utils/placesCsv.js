const { haversineKm } = require('../services/itineraryPostProcess');
const { evaluatePlaceOpeningStatus, hasOpeningHoursData } = require('./openingHours');

const PLACE_CSV_HEADERS = [
  'name',
  'category',
  'destination',
  'zone',
  'latitude',
  'longitude',
  'address',
  'phone',
  'open_24_hours',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
  'price_for_one',
  'diet_tags',
  'source',
  'verified_at',
  'is_active',
];

const EMPTY_PLACE_CSV_TEMPLATE = `${PLACE_CSV_HEADERS.join(',')}\n`;

const VALID_PLACE_CATEGORIES = new Set(['food', 'atm', 'fuel', 'toilet', 'pharmacy', 'hospital']);
const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function normalizeName(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a, b) {
  const tokensA = new Set(normalizeName(a).split(' ').filter(Boolean));
  const tokensB = new Set(normalizeName(b).split(' ').filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return overlap / Math.min(tokensA.size, tokensB.size);
}

function isValidCoordPair(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    (Math.abs(lat) > 0.01 || Math.abs(lng) > 0.01)
  );
}

function parseBoolCell(val, defaultVal = false) {
  if (val === undefined || val === null || String(val).trim() === '') return defaultVal;
  const low = String(val).trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(low)) return true;
  if (['false', '0', 'no', 'n'].includes(low)) return false;
  return null;
}

/**
 * RFC-4180 CSV parser supporting quoted strings, escaped quotes, embedded commas, and LF/CRLF.
 */
function parseCsvRows(csvText) {
  const clean = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => String(c || '').trim() !== ''));
}

function formatCsvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function serializeCsv(headers, records) {
  const lines = [headers.map(formatCsvCell).join(',')];
  for (const rec of records) {
    lines.push(headers.map((h) => formatCsvCell(rec[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function isValidDayHourSpec(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return true;
  if (['closed', 'off', '24h', '24/7', 'open 24 hours'].includes(s)) return true;
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => /^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(part));
}

function extractWeeklyHoursFromInput(input) {
  if (input?.openingHours && typeof input.openingHours === 'object' && !Array.isArray(input.openingHours)) {
    const cleaned = {};
    let hasAny = false;
    for (const day of WEEKDAY_KEYS) {
      const raw = input.openingHours[day];
      if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        const val = String(raw).trim();
        if (!isValidDayHourSpec(val)) {
          return { error: `Invalid opening hours format for "${day}": "${val}". Use HH:MM-HH:MM, closed, or 24h.` };
        }
        cleaned[day] = val;
        hasAny = true;
      }
    }
    return { openingHours: hasAny ? cleaned : null };
  }

  const cleaned = {};
  let hasAny = false;
  for (const day of WEEKDAY_KEYS) {
    const raw = input?.[day];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const val = String(raw).trim();
      if (!isValidDayHourSpec(val)) {
        return { error: `Invalid opening hours format for "${day}": "${val}". Use HH:MM-HH:MM, closed, or 24h.` };
      }
      cleaned[day] = val;
      hasAny = true;
    }
  }
  return { openingHours: hasAny ? cleaned : null };
}

function findDuplicateMatches({ name, category, destinationId, latitude, longitude, excludeId = null, existingPlaces = [] }) {
  const normTarget = normalizeName(name);
  const matches = [];

  for (const p of existingPlaces) {
    if (excludeId && p.id === excludeId) continue;
    if (category && p.category && String(p.category).toLowerCase() !== String(category).toLowerCase()) {
      continue;
    }

    const normExisting = normalizeName(p.name);
    const exactSameNameInDest = destinationId && p.destinationId === destinationId && normTarget && normExisting === normTarget;

    let distMeters = null;
    if (isValidCoordPair(latitude, longitude) && isValidCoordPair(p.latitude, p.longitude)) {
      distMeters = Math.round(haversineKm(latitude, longitude, p.latitude, p.longitude) * 1000);
    }

    const sim = tokenSimilarity(name, p.name);
    const nearbySimilar = distMeters !== null && distMeters <= 150 && sim >= 0.7;

    if (exactSameNameInDest || nearbySimilar) {
      matches.push({
        id: p.id,
        name: p.name,
        category: p.category,
        destinationId: p.destinationId,
        address: p.address || null,
        distanceMeters: distMeters,
        matchReason: exactSameNameInDest ? 'Same name & category in destination' : `Similar name within ${distMeters}m`,
      });
    }
  }

  return matches;
}

const MAX_DEST_SPREAD_KM = 200;

function computeDestinationCenters(spots = [], places = []) {
  const buckets = new Map();
  for (const row of [...spots, ...places]) {
    if (!row?.destinationId) continue;
    if (!isValidCoordPair(row.latitude, row.longitude)) continue;
    if (!buckets.has(row.destinationId)) buckets.set(row.destinationId, []);
    buckets.get(row.destinationId).push({ lat: row.latitude, lng: row.longitude });
  }
  const centers = new Map();
  for (const [destId, coords] of buckets.entries()) {
    const sortedLats = coords.map((c) => c.lat).sort((a, b) => a - b);
    const sortedLngs = coords.map((c) => c.lng).sort((a, b) => a - b);
    const mid = Math.floor(coords.length / 2);
    centers.set(destId, { lat: sortedLats[mid], lng: sortedLngs[mid], count: coords.length });
  }
  return centers;
}

/**
 * Validate and parse Place CSV rows without mutating DB (dryRun = true safe).
 */
function validatePlacesCsv({ csvText, destinations = [], zones = [], existingPlaces = [], destinationCenters = null }) {
  const matrix = parseCsvRows(csvText);
  if (matrix.length === 0) {
    return {
      ok: false,
      error: 'CSV is empty.',
      totalRows: 0,
      validCount: 0,
      duplicateCount: 0,
      errorCount: 1,
      warningCount: 0,
      rows: [],
    };
  }

  const rawHeaders = matrix[0].map((h) => String(h || '').trim().toLowerCase());
  const requiredHeaders = ['name', 'category', 'destination', 'latitude', 'longitude'];
  const missingHeaders = requiredHeaders.filter((h) => !rawHeaders.includes(h));
  if (missingHeaders.length > 0) {
    return {
      ok: false,
      error: `Missing required CSV column(s): ${missingHeaders.join(', ')}`,
      totalRows: Math.max(0, matrix.length - 1),
      validCount: 0,
      duplicateCount: 0,
      errorCount: 1,
      warningCount: 0,
      rows: [],
    };
  }

  const centersMap = destinationCenters || computeDestinationCenters([], existingPlaces);
  const destById = new Map(destinations.map((d) => [d.id, d]));
  const destByName = new Map(destinations.map((d) => [normalizeName(d.name), d]));
  const seenBatch = [...existingPlaces];

  const dataRows = matrix.slice(1);
  const parsedRows = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;
  let warningCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rawRow = dataRows[i];
    const rowObj = {};
    rawHeaders.forEach((h, idx) => {
      rowObj[h] = rawRow[idx] !== undefined ? String(rawRow[idx]).trim() : '';
    });

    const rowNumber = i + 2; // 1-based accounting for header row
    const errors = [];
    const warnings = [];

    const name = rowObj.name;
    if (!name) errors.push('Name is required.');

    const category = String(rowObj.category || '').toLowerCase();
    if (!VALID_PLACE_CATEGORIES.has(category)) {
      errors.push(`Invalid category "${rowObj.category}". Allowed: ${[...VALID_PLACE_CATEGORIES].join(', ')}.`);
    }

    const destKey = rowObj.destination;
    const matchedDest = destById.get(destKey) || destByName.get(normalizeName(destKey)) || null;
    if (!matchedDest) {
      errors.push(`Unknown destination "${rowObj.destination}".`);
    }

    let matchedZone = null;
    if (rowObj.zone && matchedDest) {
      const targetZoneNorm = normalizeName(rowObj.zone);
      matchedZone = zones.find(
        (z) => z.destinationId === matchedDest.id && (z.id === rowObj.zone || normalizeName(z.name) === targetZoneNorm)
      ) || null;
      if (!matchedZone) {
        warnings.push(`Zone "${rowObj.zone}" not found in ${matchedDest.name}; will save without zone.`);
      }
    }

    const lat = Number.parseFloat(rowObj.latitude);
    const lng = Number.parseFloat(rowObj.longitude);
    if (!isValidCoordPair(lat, lng)) {
      errors.push(`Invalid or (0,0) coordinates: lat="${rowObj.latitude}", lng="${rowObj.longitude}".`);
    } else if (matchedDest && centersMap.has(matchedDest.id)) {
      const dc = centersMap.get(matchedDest.id);
      const kmFromDest = haversineKm(dc.lat, dc.lng, lat, lng);
      if (kmFromDest > MAX_DEST_SPREAD_KM) {
        warnings.push(`Coordinates are ${Math.round(kmFromDest)} km away from ${matchedDest.name} center.`);
      }
    }

    const open24Parsed = parseBoolCell(rowObj.open_24_hours, false);
    if (open24Parsed === null) {
      errors.push(`Invalid open_24_hours value "${rowObj.open_24_hours}". Use true or false.`);
    }

    const hoursRes = extractWeeklyHoursFromInput(rowObj);
    if (hoursRes.error) errors.push(hoursRes.error);

    let priceForOne = null;
    if (rowObj.price_for_one !== undefined && rowObj.price_for_one !== '') {
      const pNum = Number.parseInt(rowObj.price_for_one, 10);
      if (!Number.isFinite(pNum) || pNum < 0 || String(pNum) !== String(rowObj.price_for_one).trim()) {
        errors.push(`Invalid price_for_one "${rowObj.price_for_one}". Must be a non-negative integer.`);
      } else {
        priceForOne = pNum;
      }
    }

    let verifiedAt = null;
    if (rowObj.verified_at) {
      const parsedDate = new Date(rowObj.verified_at);
      if (Number.isNaN(parsedDate.getTime())) {
        errors.push(`Invalid verified_at date "${rowObj.verified_at}". Use YYYY-MM-DD or ISO-8601.`);
      } else {
        verifiedAt = parsedDate;
      }
    } else {
      warnings.push('Missing verified_at date (will show as unverified).');
    }

    const isActiveParsed = parseBoolCell(rowObj.is_active, true);
    if (isActiveParsed === null) {
      errors.push(`Invalid is_active value "${rowObj.is_active}". Use true or false.`);
    }

    const dietTags = rowObj.diet_tags
      ? rowObj.diet_tags.split(/[|;]/).map((t) => t.trim().toLowerCase()).filter(Boolean)
      : [];

    if (!open24Parsed && !hoursRes.openingHours) {
      warnings.push('Missing weekly opening hours (will display "Call to confirm").');
    }

    const duplicates =
      errors.length === 0 && matchedDest
        ? findDuplicateMatches({
            name,
            category,
            destinationId: matchedDest.id,
            latitude: lat,
            longitude: lng,
            existingPlaces: seenBatch,
          })
        : [];

    let status = 'valid';
    if (errors.length > 0) {
      status = 'error';
      errorCount++;
    } else if (duplicates.length > 0) {
      status = 'duplicate';
      duplicateCount++;
    } else {
      validCount++;
      seenBatch.push({
        id: `batch:${rowNumber}`,
        name,
        category,
        destinationId: matchedDest.id,
        latitude: lat,
        longitude: lng,
        address: rowObj.address || null,
      });
    }

    if (warnings.length > 0) warningCount++;

    parsedRows.push({
      rowNumber,
      status,
      name,
      category,
      destinationName: matchedDest?.name || rowObj.destination,
      errors,
      warnings,
      duplicates,
      normalized:
        errors.length === 0
          ? {
              name,
              category,
              destinationId: matchedDest.id,
              zoneId: matchedZone ? matchedZone.id : null,
              latitude: lat,
              longitude: lng,
              address: rowObj.address || null,
              phone: rowObj.phone || null,
              openingHours: hoursRes.openingHours || null,
              open24Hours: Boolean(open24Parsed),
              priceForOne,
              dietTags,
              source: rowObj.source || 'csv_import',
              verifiedAt,
              isActive: isActiveParsed !== false,
            }
          : null,
    });
  }

  return {
    ok: true,
    totalRows: parsedRows.length,
    validCount,
    duplicateCount,
    errorCount,
    warningCount,
    rows: parsedRows,
  };
}

const SPOT_AUDIT_CSV_HEADERS = [
  'id',
  'name',
  'type',
  'destination',
  'zone',
  'latitude',
  'longitude',
  'openingTime',
  'closingTime',
  'open_24_hours',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
  'closedDays',
  'issues',
];

/**
 * Inspect an existing TravelSpot for missing/suspicious coords (relative to its own destination,
 * never hardcoded to India), missing opening hours (supports open24Hours & weekly JSON),
 * or missing/empty closedDays. Never guesses or fills any missing value.
 */
function auditTravelSpotRecord(spot, destCenter = null) {
  const issues = [];
  const lat = spot.latitude;
  const lng = spot.longitude;
  const resolvedCenter =
    destCenter instanceof Map ? destCenter.get(spot.destinationId) || null : destCenter;

  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    issues.push('missing_coordinates');
  } else if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) {
    issues.push('suspicious_zero_coordinates');
  } else if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    issues.push('invalid_coordinate_range');
  } else if (resolvedCenter && resolvedCenter.count >= 2) {
    const km = haversineKm(resolvedCenter.lat, resolvedCenter.lng, lat, lng);
    if (km > MAX_DEST_SPREAD_KM) {
      issues.push('suspicious_destination_mismatch');
    }
  }

  if (!hasOpeningHoursData(spot)) {
    issues.push('missing_opening_hours');
  }

  if (!spot.open24Hours && (!Array.isArray(spot.closedDays) || spot.closedDays.length === 0)) {
    issues.push('missing_closed_days');
  }

  return issues;
}

function isValidHHMM(str) {
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(str || '').trim());
}

/**
 * Validate & diff a TravelSpot audit CSV import matched strictly by `id`.
 * Blank cells NEVER erase existing DB values. Produces exact `before` and `after` previews.
 */
function validateAndPrepareSpotAuditCsv({ csvText, existingSpots = [], destinationCenters = null }) {
  const matrix = parseCsvRows(csvText);
  if (matrix.length === 0) {
    return { ok: false, error: 'CSV is empty.', totalRows: 0, validCount: 0, unchangedCount: 0, errorCount: 1, rows: [] };
  }

  const rawHeaders = matrix[0].map((h) => String(h || '').trim().toLowerCase());
  if (!rawHeaders.includes('id')) {
    return {
      ok: false,
      error: 'TravelSpot CSV import requires an "id" column to match records safely.',
      totalRows: Math.max(0, matrix.length - 1),
      validCount: 0,
      unchangedCount: 0,
      errorCount: 1,
      rows: [],
    };
  }

  const centersMap = destinationCenters || computeDestinationCenters(existingSpots);
  const spotById = new Map(existingSpots.map((s) => [s.id, s]));
  const dataRows = matrix.slice(1);
  const parsedRows = [];
  let validCount = 0;
  let unchangedCount = 0;
  let errorCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rawRow = dataRows[i];
    const rowObj = {};
    rawHeaders.forEach((h, idx) => {
      rowObj[h] = rawRow[idx] !== undefined ? String(rawRow[idx]).trim() : '';
    });

    const rowNumber = i + 2;
    const spotId = rowObj.id;
    const existing = spotById.get(spotId);
    const errors = [];
    const warnings = [];

    if (!spotId) {
      errors.push('Spot id is required.');
    } else if (!existing) {
      errors.push(`Unknown TravelSpot id "${spotId}".`);
    }

    if (errors.length > 0) {
      errorCount++;
      parsedRows.push({
        rowNumber,
        id: spotId || '',
        name: rowObj.name || '',
        destinationName: rowObj.destination || '',
        status: 'error',
        errors,
        warnings,
        before: null,
        after: null,
        changes: [],
        updateData: null,
      });
      continue;
    }

    const updateData = {};
    const before = {
      name: existing.name,
      latitude: existing.latitude,
      longitude: existing.longitude,
      openingTime: existing.openingTime || null,
      closingTime: existing.closingTime || null,
      open24Hours: Boolean(existing.open24Hours),
      openingHours: existing.openingHours || null,
      closedDays: Array.isArray(existing.closedDays) ? existing.closedDays : [],
    };
    const after = {
      ...before,
      openingHours: before.openingHours && typeof before.openingHours === 'object' ? { ...before.openingHours } : before.openingHours,
      closedDays: [...before.closedDays],
    };

    // Latitude / Longitude — only update non-blank cells
    const hasLatCell = rowObj.latitude !== undefined && rowObj.latitude !== '';
    const hasLngCell = rowObj.longitude !== undefined && rowObj.longitude !== '';
    if (hasLatCell || hasLngCell) {
      const nextLat = hasLatCell ? Number.parseFloat(rowObj.latitude) : existing.latitude;
      const nextLng = hasLngCell ? Number.parseFloat(rowObj.longitude) : existing.longitude;
      if (!isValidCoordPair(nextLat, nextLng)) {
        errors.push(`Invalid or (0,0) coordinates: lat="${rowObj.latitude || existing.latitude}", lng="${rowObj.longitude || existing.longitude}".`);
      } else {
        const dc = centersMap.get(existing.destinationId);
        if (dc && dc.count >= 2 && haversineKm(dc.lat, dc.lng, nextLat, nextLng) > MAX_DEST_SPREAD_KM) {
          warnings.push(`Coordinates are >${MAX_DEST_SPREAD_KM} km from destination center.`);
        }
        if (hasLatCell && nextLat !== existing.latitude) {
          updateData.latitude = nextLat;
          after.latitude = nextLat;
        }
        if (hasLngCell && nextLng !== existing.longitude) {
          updateData.longitude = nextLng;
          after.longitude = nextLng;
        }
      }
    }

    // Legacy openingTime / closingTime — only update non-blank cells
    const openTimeRaw = rowObj.openingtime;
    const closeTimeRaw = rowObj.closingtime;
    if (openTimeRaw !== undefined && openTimeRaw !== '') {
      if (!isValidHHMM(openTimeRaw)) {
        errors.push(`Invalid openingTime "${openTimeRaw}". Use HH:MM.`);
      } else if (openTimeRaw !== (existing.openingTime || '')) {
        updateData.openingTime = openTimeRaw;
        after.openingTime = openTimeRaw;
      }
    }
    if (closeTimeRaw !== undefined && closeTimeRaw !== '') {
      if (!isValidHHMM(closeTimeRaw)) {
        errors.push(`Invalid closingTime "${closeTimeRaw}". Use HH:MM.`);
      } else if (closeTimeRaw !== (existing.closingTime || '')) {
        updateData.closingTime = closeTimeRaw;
        after.closingTime = closeTimeRaw;
      }
    }

    // open_24_hours — only update non-blank cell
    if (rowObj.open_24_hours !== undefined && rowObj.open_24_hours !== '') {
      const boolVal = parseBoolCell(rowObj.open_24_hours, null);
      if (boolVal === null) {
        errors.push(`Invalid open_24_hours value "${rowObj.open_24_hours}". Use true or false.`);
      } else if (boolVal !== Boolean(existing.open24Hours)) {
        updateData.open24Hours = boolVal;
        after.open24Hours = boolVal;
      }
    }

    // Weekly hours mon..sun — non-blank weekday cells merge onto existing openingHours; blank cells NEVER erase existing!
    const nonBlankDays = WEEKDAY_KEYS.filter((d) => rowObj[d] !== undefined && rowObj[d] !== '');
    if (nonBlankDays.length > 0) {
      const mergedHours =
        before.openingHours && typeof before.openingHours === 'object' && !Array.isArray(before.openingHours)
          ? { ...before.openingHours }
          : {};
      let dayErr = false;
      for (const d of nonBlankDays) {
        const val = rowObj[d];
        if (!isValidDayHourSpec(val)) {
          errors.push(`Invalid opening hours for "${d}": "${val}".`);
          dayErr = true;
        } else {
          mergedHours[d] = val;
        }
      }
      if (!dayErr && JSON.stringify(mergedHours) !== JSON.stringify(before.openingHours || {})) {
        updateData.openingHours = mergedHours;
        after.openingHours = mergedHours;
      }
    }

    // closedDays — non-blank cell only; blank cells NEVER erase existing closedDays
    const closedRaw = rowObj.closeddays;
    if (closedRaw !== undefined && closedRaw !== '') {
      const nextDays = closedRaw.split(/[|;]/).map((d) => d.trim()).filter(Boolean);
      if (JSON.stringify(nextDays) !== JSON.stringify(before.closedDays)) {
        updateData.closedDays = nextDays;
        after.closedDays = nextDays;
      }
    }

    if (errors.length > 0) {
      errorCount++;
      parsedRows.push({
        rowNumber,
        id: existing.id,
        name: existing.name,
        destinationName: existing.destination?.name || '',
        status: 'error',
        errors,
        warnings,
        before,
        after: null,
        changes: [],
        updateData: null,
      });
      continue;
    }

    const changes = [];
    for (const field of ['latitude', 'longitude', 'openingTime', 'closingTime', 'open24Hours', 'openingHours', 'closedDays']) {
      if (Object.prototype.hasOwnProperty.call(updateData, field)) {
        changes.push({ field, before: before[field], after: after[field] });
      }
    }

    const status = changes.length > 0 ? 'valid' : 'unchanged';
    if (status === 'valid') validCount++;
    else unchangedCount++;

    parsedRows.push({
      rowNumber,
      id: existing.id,
      name: existing.name,
      destinationName: existing.destination?.name || '',
      status,
      errors,
      warnings,
      before,
      after,
      changes,
      updateData: changes.length > 0 ? updateData : null,
    });
  }

  return {
    ok: true,
    totalRows: parsedRows.length,
    validCount,
    unchangedCount,
    errorCount,
    rows: parsedRows,
  };
}

module.exports = {
  PLACE_CSV_HEADERS,
  SPOT_AUDIT_CSV_HEADERS,
  EMPTY_PLACE_CSV_TEMPLATE,
  VALID_PLACE_CATEGORIES,
  WEEKDAY_KEYS,
  MAX_DEST_SPREAD_KM,
  normalizeName,
  isValidCoordPair,
  computeDestinationCenters,
  parseCsvRows,
  serializeCsv,
  extractWeeklyHoursFromInput,
  findDuplicateMatches,
  validatePlacesCsv,
  auditTravelSpotRecord,
  validateAndPrepareSpotAuditCsv,
  evaluatePlaceOpeningStatus,
  hasOpeningHoursData,
};
