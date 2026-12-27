import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ExcelJS from 'exceljs';
import {
  DestinationType,
  DifficultyLevel,
  ExclusiveCategory,
  Prisma,
  PrismaClient,
  SpotType,
  VisitSlot,
} from '@prisma/client';

const prisma = new PrismaClient();

const XLSX_PATH = path.resolve(__dirname, 'seed-data', 'travenic-master.xlsx');
const FLOW_PATH = path.resolve(__dirname, 'seed-data', 'filling-flow.txt');

const DESTINATION_TYPES: readonly DestinationType[] = ['city', 'region', 'island', 'district'];
const SPOT_TYPES: readonly SpotType[] = [
  'waterfall',
  'viewpoint',
  'cave',
  'market',
  'lake',
  'village',
  'museum',
  'trek',
  'temple',
  'park',
];
const VISIT_SLOTS: readonly VisitSlot[] = ['morning', 'afternoon', 'evening', 'anytime'];
const DIFFICULTY_LEVELS: readonly DifficultyLevel[] = ['easy', 'moderate', 'hard'];
const EXCLUSIVE_CATEGORIES: readonly ExclusiveCategory[] = [
  'HOSTEL',
  'HOTEL',
  'STAY',
  'FOOD',
  'SHOPPING',
  'EXPERIENCE',
];

interface FieldGuideEntry {
  sheet: string;
  field: string;
  required: boolean;
  defaultValue?: string;
  savedAsRaw: string;
  dbTarget: string; // e.g. "travel_spots.thumbnailUrl" or "activities.title"
}

type FieldGuideMap = Map<string, Map<string, FieldGuideEntry>>;

interface TableStats {
  sheet: string;
  table: string;
  inserted: number;
  updated: number;
  skipped: number;
}

/**
 * Unwraps ExcelJS cell values (formulas, shared/array formulas, rich text, hyperlinks).
 */
function unwrapCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    const obj = value as unknown as Record<string, unknown>;
    if ('result' in obj) {
      return unwrapCellValue(obj.result as ExcelJS.CellValue);
    }
    if ('formula' in obj || 'sharedFormula' in obj) {
      return undefined;
    }
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((part) => String((part as { text?: string }).text ?? '')).join('');
    }
    if ('hyperlink' in obj) {
      return obj.text ?? obj.hyperlink;
    }
    if ('text' in obj) {
      return obj.text;
    }
    if ('error' in obj) {
      return undefined;
    }
  }
  return value;
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  return false;
}

function asTrimmedString(value: unknown): string | undefined {
  if (isBlank(value)) return undefined;
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function requireString(value: unknown, fieldName: string): string {
  const s = asTrimmedString(value);
  if (!s) {
    throw new Error(`Missing required field "${fieldName}"`);
  }
  return s;
}

function asBoolean(value: unknown, fieldName: string): boolean | undefined {
  if (isBlank(value)) return undefined;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'yes' || normalized === 'true') return true;
  if (normalized === 'no' || normalized === 'false') return false;
  throw new Error(`Invalid yes/no boolean for "${fieldName}": ${String(value)}`);
}

function asNumber(
  value: unknown,
  fieldName: string,
  opts?: { integer?: boolean; min?: number; max?: number; gt?: number }
): number | undefined {
  if (isBlank(value)) return undefined;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid number for "${fieldName}": ${String(value)}`);
  }
  if (opts?.integer && !Number.isInteger(num)) {
    throw new Error(`Expected integer for "${fieldName}": ${num}`);
  }
  if (opts?.min !== undefined && num < opts.min) {
    throw new Error(`"${fieldName}" (${num}) must be >= ${opts.min}`);
  }
  if (opts?.max !== undefined && num > opts.max) {
    throw new Error(`"${fieldName}" (${num}) must be <= ${opts.max}`);
  }
  if (opts?.gt !== undefined && num <= opts.gt) {
    throw new Error(`"${fieldName}" (${num}) must be > ${opts.gt}`);
  }
  return num;
}

function requireNumber(
  value: unknown,
  fieldName: string,
  opts?: { integer?: boolean; min?: number; max?: number; gt?: number }
): number {
  const n = asNumber(value, fieldName, opts);
  if (n === undefined) {
    throw new Error(`Missing required number field "${fieldName}"`);
  }
  return n;
}

function asTimeHHmm(value: unknown, fieldName: string): string | undefined {
  if (isBlank(value)) return undefined;
  if (value instanceof Date) {
    const hh = String(value.getUTCHours()).padStart(2, '0');
    const mm = String(value.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const totalMinutes = Math.round(value * 24 * 60);
    const hh = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
    const mm = String(totalMinutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  const s = String(value).trim();
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!match) {
    throw new Error(`Invalid HH:mm time for "${fieldName}": ${s}`);
  }
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function asDate(value: unknown, fieldName: string): Date | undefined {
  if (isBlank(value)) return undefined;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`Invalid Date for "${fieldName}"`);
    }
    return value;
  }
  if (typeof value === 'number') {
    // Excel serial date (days since 1899-12-30)
    const utcMs = Math.round((value - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    if (Number.isNaN(d.getTime())) {
      throw new Error(`Invalid Excel date serial for "${fieldName}": ${value}`);
    }
    return d;
  }
  const parsed = new Date(String(value).trim());
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date string for "${fieldName}": ${String(value)}`);
  }
  return parsed;
}

function asStringList(value: unknown): string[] | undefined {
  if (isBlank(value)) return undefined;
  if (Array.isArray(value)) {
    const arr = value.map((v) => String(v).trim()).filter(Boolean);
    return arr.length > 0 ? arr : undefined;
  }
  const items = String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function asEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
  opts?: { caseInsensitive?: boolean }
): T | undefined {
  const s = asTrimmedString(value);
  if (s === undefined) return undefined;
  if (opts?.caseInsensitive) {
    const found = allowed.find((item) => item.toLowerCase() === s.toLowerCase());
    if (found) return found;
  } else if ((allowed as readonly string[]).includes(s)) {
    return s as T;
  }
  throw new Error(`Invalid value "${s}" for "${fieldName}". Allowed: ${allowed.join(', ')}`);
}

function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
  opts?: { caseInsensitive?: boolean }
): T {
  const v = asEnum(value, allowed, fieldName, opts);
  if (v === undefined) {
    throw new Error(`Missing required enum field "${fieldName}"`);
  }
  return v;
}

function requireJsonObject(value: unknown, fieldName: string): Prisma.InputJsonValue {
  if (isBlank(value)) {
    throw new Error(`Missing required JSON field "${fieldName}"`);
  }
  if (typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
    return value as Prisma.InputJsonObject;
  }
  const raw = String(value).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON for "${fieldName}": ${raw}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`"${fieldName}" must be a JSON object`);
  }
  return parsed as Prisma.InputJsonObject;
}

/**
 * Strips keys whose value is `undefined` so Prisma omits blank cells and applies DB defaults.
 */
function omitUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

/**
 * Parses the "Field guide" tab so each tab header is validated against its documented DB target.
 */
function parseFieldGuide(wb: ExcelJS.Workbook): FieldGuideMap {
  const ws = wb.getWorksheet('Field guide');
  if (!ws) {
    throw new Error('Missing "Field guide" tab in workbook');
  }

  const map: FieldGuideMap = new Map();
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const sheet = asTrimmedString(unwrapCellValue(row.getCell(1).value));
    const field = asTrimmedString(unwrapCellValue(row.getCell(2).value));
    if (!sheet || !field) continue;

    const requiredRaw = asTrimmedString(unwrapCellValue(row.getCell(3).value));
    const defaultValue = asTrimmedString(unwrapCellValue(row.getCell(4).value));
    const savedAsRaw = asTrimmedString(unwrapCellValue(row.getCell(6).value)) ?? '';

    const targetMatch = /([A-Za-z0-9_]+\.[A-Za-z0-9_]+)/.exec(savedAsRaw);
    const dbTarget = targetMatch ? targetMatch[1] : savedAsRaw;

    if (!map.has(sheet)) {
      map.set(sheet, new Map());
    }
    map.get(sheet)!.set(field, {
      sheet,
      field,
      required: requiredRaw?.toLowerCase() === 'yes',
      defaultValue,
      savedAsRaw,
      dbTarget,
    });
  }
  return map;
}

/**
 * Reads data rows from a sheet, skipping column A ("check") as data and skipping rows where check !== "OK".
 */
async function processSheet(
  wb: ExcelJS.Workbook,
  fieldGuide: FieldGuideMap,
  sheetName: string,
  tableName: string,
  statsMap: Map<string, TableStats>,
  handler: (row: Record<string, unknown>, rowNumber: number) => Promise<'inserted' | 'updated'>
): Promise<void> {
  const stats: TableStats = { sheet: sheetName, table: tableName, inserted: 0, updated: 0, skipped: 0 };
  statsMap.set(sheetName, stats);

  const ws = wb.getWorksheet(sheetName);
  if (!ws) {
    console.warn(`⚠️  Sheet "${sheetName}" not found in workbook; skipping.`);
    return;
  }

  const headerRow = ws.getRow(1);
  const headersByCol = new Map<number, string>();

  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const h = asTrimmedString(unwrapCellValue(cell.value));
    if (!h) return;
    if (colNumber === 1 && h.toLowerCase() === 'check') return;
    headersByCol.set(colNumber, h);
  });

  const guideForSheet = fieldGuide.get(sheetName);
  if (guideForSheet) {
    for (const header of headersByCol.values()) {
      if (!guideForSheet.has(header)) {
        console.warn(`⚠️  [${sheetName}] Header "${header}" is not listed in "Field guide".`);
      }
    }
  }

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const checkVal = asTrimmedString(unwrapCellValue(row.getCell(1).value));

    const record: Record<string, unknown> = {};
    let hasData = false;

    for (const [colIdx, headerName] of headersByCol.entries()) {
      const val = unwrapCellValue(row.getCell(colIdx).value);
      if (!isBlank(val)) {
        hasData = true;
      }
      record[headerName] = val;
    }

    // Ignore trailing blank template rows in Excel sheets
    if (!hasData && !checkVal) {
      continue;
    }

    if (checkVal !== 'OK') {
      stats.skipped += 1;
      console.warn(`⏭️  [${sheetName}] Row ${r} skipped (check="${checkVal ?? ''}")`);
      continue;
    }

    try {
      const outcome = await handler(record, r);
      if (outcome === 'inserted') stats.inserted += 1;
      else stats.updated += 1;
    } catch (err) {
      stats.skipped += 1;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`❌ [${sheetName}] Row ${r} failed and was skipped: ${msg}`);
    }
  }
}

async function upsertByLookup(
  findExisting: () => Promise<{ id: string } | null>,
  updateById: (id: string) => Promise<{ id: string }>,
  createNew: () => Promise<{ id: string }>
): Promise<{ id: string; outcome: 'inserted' | 'updated' }> {
  const existing = await findExisting();
  if (existing) {
    const updated = await updateById(existing.id);
    return { id: updated.id, outcome: 'updated' };
  }
  const created = await createNew();
  return { id: created.id, outcome: 'inserted' };
}

async function main(): Promise<void> {
  if (!fs.existsSync(XLSX_PATH)) {
    throw new Error(`Master workbook not found at ${XLSX_PATH}`);
  }
  if (!fs.existsSync(FLOW_PATH)) {
    console.warn(`⚠️  Filling flow reference not found at ${FLOW_PATH}; proceeding with built-in sheet order.`);
  }

  console.log(`📖 Loading ${XLSX_PATH}...`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(XLSX_PATH);

  const fieldGuide = parseFieldGuide(wb);
  const statsMap = new Map<string, TableStats>();

  // Natural-key lookup caches (with DB fallback so partial/re-ordered runs also resolve existing DB rows)
  const stateIdByCode = new Map<string, string>();
  const stateNames = new Set<string>();
  const destIdBySlug = new Map<string, string>();
  const zoneIdByDestAndName = new Map<string, string>();
  const spotIdBySlug = new Map<string, string>();
  const circuitIdBySlug = new Map<string, string>();
  const providerIdByName = new Map<string, string>();
  const vehicleIdByName = new Map<string, string>();
  const quizVersionIdByNum = new Map<number, string>();
  const quizQuestionIdByVerAndOrder = new Map<string, string>();

  const resolveStateId = async (code: string): Promise<string> => {
    const cached = stateIdByCode.get(code);
    if (cached) return cached;
    const found = await prisma.state.findUnique({ where: { code }, select: { id: true } });
    if (!found) throw new Error(`State with code "${code}" not found`);
    stateIdByCode.set(code, found.id);
    return found.id;
  };

  const resolveDestinationId = async (slug: string): Promise<string> => {
    const cached = destIdBySlug.get(slug);
    if (cached) return cached;
    const found = await prisma.destination.findUnique({ where: { slug }, select: { id: true } });
    if (!found) throw new Error(`Destination with slug "${slug}" not found`);
    destIdBySlug.set(slug, found.id);
    return found.id;
  };

  const resolveZoneId = async (destinationId: string, zoneName: string): Promise<string> => {
    const key = `${destinationId}::${zoneName}`;
    const cached = zoneIdByDestAndName.get(key);
    if (cached) return cached;
    const found = await prisma.zone.findUnique({
      where: { name_destinationId: { name: zoneName, destinationId } },
      select: { id: true },
    });
    if (!found) throw new Error(`Zone "${zoneName}" not found for destinationId "${destinationId}"`);
    zoneIdByDestAndName.set(key, found.id);
    return found.id;
  };

  const resolveSpotId = async (slug: string): Promise<string> => {
    const cached = spotIdBySlug.get(slug);
    if (cached) return cached;
    const found = await prisma.travelSpot.findUnique({ where: { slug }, select: { id: true } });
    if (!found) throw new Error(`TravelSpot with slug "${slug}" not found`);
    spotIdBySlug.set(slug, found.id);
    return found.id;
  };

  const resolveCircuitId = async (slug: string): Promise<string> => {
    const cached = circuitIdBySlug.get(slug);
    if (cached) return cached;
    const found = await prisma.circuit.findUnique({ where: { slug }, select: { id: true } });
    if (!found) throw new Error(`Circuit with slug "${slug}" not found`);
    circuitIdBySlug.set(slug, found.id);
    return found.id;
  };

  const resolveProviderId = async (name: string): Promise<string> => {
    const cached = providerIdByName.get(name);
    if (cached) return cached;
    const found = await prisma.transportProvider.findFirst({ where: { name }, select: { id: true } });
    if (!found) throw new Error(`TransportProvider "${name}" not found`);
    providerIdByName.set(name, found.id);
    return found.id;
  };

  const resolveVehicleId = async (name: string): Promise<string> => {
    const cached = vehicleIdByName.get(name);
    if (cached) return cached;
    const found = await prisma.vehicleModel.findFirst({ where: { name }, select: { id: true } });
    if (!found) throw new Error(`VehicleModel "${name}" not found`);
    vehicleIdByName.set(name, found.id);
    return found.id;
  };

  const resolveQuizVersionId = async (version: number): Promise<string> => {
    const cached = quizVersionIdByNum.get(version);
    if (cached) return cached;
    const found = await prisma.travelerDNAQuizVersion.findUnique({ where: { version }, select: { id: true } });
    if (!found) throw new Error(`TravelerDNAQuizVersion ${version} not found`);
    quizVersionIdByNum.set(version, found.id);
    return found.id;
  };

  const resolveQuizQuestionId = async (quizVersion: number, order: number): Promise<string> => {
    const key = `${quizVersion}::${order}`;
    const cached = quizQuestionIdByVerAndOrder.get(key);
    if (cached) return cached;
    const quizVersionId = await resolveQuizVersionId(quizVersion);
    const found = await prisma.travelerDNAQuestion.findFirst({
      where: { quizVersionId, order },
      select: { id: true },
    });
    if (!found) throw new Error(`TravelerDNAQuestion (version=${quizVersion}, order=${order}) not found`);
    quizQuestionIdByVerAndOrder.set(key, found.id);
    return found.id;
  };

  // Step 1: States (states)
  await processSheet(wb, fieldGuide, 'States', 'states', statsMap, async (row) => {
    const name = requireString(row.name, 'name');
    const code = requireString(row.code, 'code');
    if (code.length > 10) throw new Error(`State code "${code}" exceeds 10 chars`);

    const fields: Omit<Prisma.StateUncheckedCreateInput, 'code' | 'name'> = omitUndefined({
      country: asTrimmedString(row.country),
      description: asTrimmedString(row.description),
      coverImage: asTrimmedString(row.coverImage), // Field guide: states.imageUrl
    });

    const existing = await prisma.state.findUnique({ where: { code }, select: { id: true } });
    const saved = await prisma.state.upsert({
      where: { code },
      create: { name, code, ...fields },
      update: { name, ...fields },
      select: { id: true, code: true, name: true },
    });

    stateIdByCode.set(saved.code, saved.id);
    stateNames.add(saved.name);
    return existing ? 'updated' : 'inserted';
  });

  // Step 2: Destinations (destinations)
  await processSheet(wb, fieldGuide, 'Destinations', 'destinations', statsMap, async (row) => {
    const stateCode = requireString(row.stateCode, 'stateCode');
    const stateId = await resolveStateId(stateCode);
    const name = requireString(row.name, 'name');
    const slug = requireString(row.slug, 'slug');

    const fields: Omit<Prisma.DestinationUncheckedCreateInput, 'name' | 'slug' | 'stateId'> = omitUndefined({
      type: asEnum(row.type, DESTINATION_TYPES, 'type'),
      avgDays: asNumber(row.avgDays, 'avgDays', { integer: true, gt: 0 }),
      priorityScore: asNumber(row.priorityScore, 'priorityScore', { integer: true }),
      description: asTrimmedString(row.description),
      heroImage: asTrimmedString(row.heroImage), // Field guide: destinations.imageUrl
      budgetInfo: asTrimmedString(row.budgetInfo),
      checklistInfo: asTrimmedString(row.checklistInfo),
      hubInfo: asTrimmedString(row.hubInfo),
    });

    const existing = await prisma.destination.findUnique({ where: { slug }, select: { id: true } });
    const saved = await prisma.destination.upsert({
      where: { slug },
      create: { name, slug, stateId, ...fields },
      update: { name, stateId, ...fields },
      select: { id: true, slug: true },
    });

    destIdBySlug.set(saved.slug, saved.id);
    return existing ? 'updated' : 'inserted';
  });

  // Step 3: Zones (zones)
  await processSheet(wb, fieldGuide, 'Zones', 'zones', statsMap, async (row) => {
    const destinationSlug = requireString(row.destinationSlug, 'destinationSlug');
    const destinationId = await resolveDestinationId(destinationSlug);
    const name = requireString(row.name, 'name');

    const existing = await prisma.zone.findUnique({
      where: { name_destinationId: { name, destinationId } },
      select: { id: true },
    });
    const saved = await prisma.zone.upsert({
      where: { name_destinationId: { name, destinationId } },
      create: { name, destinationId },
      update: {},
      select: { id: true },
    });

    zoneIdByDestAndName.set(`${destinationId}::${name}`, saved.id);
    return existing ? 'updated' : 'inserted';
  });

  // Step 4: Spots (travel_spots)
  await processSheet(wb, fieldGuide, 'Spots', 'travel_spots', statsMap, async (row) => {
    const destinationSlug = requireString(row.destinationSlug, 'destinationSlug');
    const destinationId = await resolveDestinationId(destinationSlug);
    const zoneName = asTrimmedString(row.zoneName);
    const zoneId = zoneName ? await resolveZoneId(destinationId, zoneName) : undefined;

    const name = requireString(row.name, 'name');
    const slug = requireString(row.slug, 'slug');
    const latitude = requireNumber(row.latitude, 'latitude', { min: -90, max: 90 });
    const longitude = requireNumber(row.longitude, 'longitude', { min: -180, max: 180 });

    const fields: Omit<Prisma.TravelSpotUncheckedCreateInput, 'name' | 'slug' | 'latitude' | 'longitude' | 'destinationId'> =
      omitUndefined({
        zoneId,
        visitDurationMinutes: asNumber(row.visitDurationMinutes, 'visitDurationMinutes', { integer: true, gt: 0 }),
        type: asEnum(row.type, SPOT_TYPES, 'type'),
        recommendedVisitSlot: asEnum(row.recommendedVisitSlot, VISIT_SLOTS, 'recommendedVisitSlot'),
        openingTime: asTimeHHmm(row.openingTime, 'openingTime'),
        closingTime: asTimeHHmm(row.closingTime, 'closingTime'),
        closedDays: asStringList(row.closedDays),
        bestMonths: asTrimmedString(row.bestMonths),
        difficultyLevel: asEnum(row.difficultyLevel, DIFFICULTY_LEVELS, 'difficultyLevel'),
        walkingRequiredMinutes: asNumber(row.walkingRequiredMinutes, 'walkingRequiredMinutes', { integer: true, min: 0 }),
        priorityScore: asNumber(row.priorityScore, 'priorityScore', { integer: true, min: 1, max: 10 }),
        physicalEffort: asNumber(row.physicalEffort, 'physicalEffort', { integer: true, min: 1, max: 10 }),
        mentalEffort: asNumber(row.mentalEffort, 'mentalEffort', { integer: true, min: 1, max: 10 }),
        popularity: asNumber(row.popularity, 'popularity', { min: 0, max: 10 }),
        uniqueness: asNumber(row.uniqueness, 'uniqueness', { min: 0, max: 10 }),
        tags: asStringList(row.tags),
        suitableFor: asStringList(row.suitableFor),
        entryFee: asNumber(row.entryFee, 'entryFee', { integer: true, min: 0 }),
        description: asTrimmedString(row.description),
        aiSummary: asTrimmedString(row.aiSummary),
        travelTips: asTrimmedString(row.travelTips), // Field guide: travel_spots.travelTip
        moneySavingTip: asTrimmedString(row.moneySavingTip),
        scamWarning: asTrimmedString(row.scamWarning),
        localTransportInfo: asTrimmedString(row.localTransportInfo),
        imageUrl: asTrimmedString(row.imageUrl), // Field guide: travel_spots.thumbnailUrl
        galleryUrls: asStringList(row.galleryUrls),
      });

    const existing = await prisma.travelSpot.findUnique({ where: { slug }, select: { id: true } });
    const saved = await prisma.travelSpot.upsert({
      where: { slug },
      create: { name, slug, latitude, longitude, destinationId, ...fields },
      update: { name, latitude, longitude, destinationId, ...fields },
      select: { id: true, slug: true },
    });

    spotIdBySlug.set(saved.slug, saved.id);
    return existing ? 'updated' : 'inserted';
  });

  // Step 5: Activities (activities)
  await processSheet(wb, fieldGuide, 'Activities', 'activities', statsMap, async (row) => {
    const spotSlug = requireString(row.spotSlug, 'spotSlug');
    const travelSpotId = await resolveSpotId(spotSlug); // Field guide: activities.spot_id
    const name = requireString(row.name, 'name'); // Field guide: activities.title
    const price = requireNumber(row.price, 'price', { min: 0 }); // Field guide: activities.pricePerPerson

    const difficulty = asTrimmedString(row.difficulty);
    if (difficulty && difficulty.length > 20) {
      throw new Error(`Activity difficulty "${difficulty}" exceeds 20 chars`);
    }

    const optionalFields: Partial<Prisma.ActivityUncheckedCreateInput> = omitUndefined({
      description: asTrimmedString(row.description),
      isBookable: asBoolean(row.isBookable, 'isBookable'),
      durationMinutes: asNumber(row.durationMinutes, 'durationMinutes', { integer: true, gt: 0 }),
      difficulty,
      imageUrl: asTrimmedString(row.imageUrl),
      vendorRequired: asBoolean(row.vendorRequired, 'vendorRequired'),
    });

    const { outcome } = await upsertByLookup(
      () => prisma.activity.findFirst({ where: { travelSpotId, name }, select: { id: true } }),
      (id) =>
        prisma.activity.update({
          where: { id },
          data: { name, price, travelSpotId, ...optionalFields },
          select: { id: true },
        }),
      () =>
        prisma.activity.create({
          data: { name, price, travelSpotId, ...optionalFields },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Step 6a: Circuits (circuits)
  await processSheet(wb, fieldGuide, 'Circuits', 'circuits', statsMap, async (row) => {
    const circuitName = requireString(row.circuitName, 'circuitName');
    const slug = requireString(row.slug, 'slug');
    const destinationState = requireString(row.destinationState, 'destinationState');

    if (stateNames.size > 0 && !stateNames.has(destinationState)) {
      const dbState = await prisma.state.findUnique({ where: { name: destinationState }, select: { id: true } });
      if (!dbState) {
        throw new Error(`State name "${destinationState}" not found in States`);
      }
      stateNames.add(destinationState);
    }

    const fields: Omit<Prisma.CircuitUncheckedCreateInput, 'circuitName' | 'slug' | 'destinationState'> = omitUndefined({
      description: asTrimmedString(row.description),
      region: asTrimmedString(row.region),
      tags: asStringList(row.tags),
      difficultyLevel: asTrimmedString(row.difficultyLevel)?.toLowerCase(),
      estimatedBudget: asNumber(row.estimatedBudget, 'estimatedBudget', { min: 0 }),
      recommendedDuration: asNumber(row.recommendedDuration, 'recommendedDuration', { integer: true, gt: 0 }),
      bestSeason: asTrimmedString(row.bestSeason),
      backpackerScore: asNumber(row.backpackerScore, 'backpackerScore', { min: 0 }),
      coverImage: asTrimmedString(row.coverImage),
      status: asTrimmedString(row.status)?.toLowerCase(),
      isFeatured: asBoolean(row.isFeatured, 'isFeatured'),
      isTrending: asBoolean(row.isTrending, 'isTrending'),
    });

    const existing = await prisma.circuit.findUnique({ where: { slug }, select: { id: true } });
    const saved = await prisma.circuit.upsert({
      where: { slug },
      create: { circuitName, slug, destinationState, ...fields },
      update: { circuitName, destinationState, ...fields },
      select: { id: true, slug: true },
    });

    circuitIdBySlug.set(saved.slug, saved.id);
    return existing ? 'updated' : 'inserted';
  });

  // Step 6b: CircuitStops (circuit_stops)
  await processSheet(wb, fieldGuide, 'CircuitStops', 'circuit_stops', statsMap, async (row) => {
    const circuitSlug = requireString(row.circuitSlug, 'circuitSlug');
    const circuitId = await resolveCircuitId(circuitSlug);
    const stopOrder = requireNumber(row.stopOrder, 'stopOrder', { integer: true, gt: 0 });
    const destinationSlug = requireString(row.destinationSlug, 'destinationSlug');
    const destinationId = await resolveDestinationId(destinationSlug);

    const fields: Omit<Prisma.CircuitStopUncheckedCreateInput, 'circuitId' | 'stopOrder' | 'destinationId'> =
      omitUndefined({
        averageStayTime: asTrimmedString(row.averageStayTime),
        travelTimeToNextStop: asNumber(row.travelTimeToNextStop, 'travelTimeToNextStop', { integer: true, min: 0 }),
        transportOptions: asStringList(row.transportOptions),
        weatherSensitivity: asTrimmedString(row.weatherSensitivity),
        recommendedActivities: asStringList(row.recommendedActivities),
      });

    const existing = await prisma.circuitStop.findUnique({
      where: { circuitId_stopOrder: { circuitId, stopOrder } },
      select: { id: true },
    });
    await prisma.circuitStop.upsert({
      where: { circuitId_stopOrder: { circuitId, stopOrder } },
      create: { circuitId, stopOrder, destinationId, ...fields },
      update: { destinationId, ...fields },
    });

    return existing ? 'updated' : 'inserted';
  });

  // Step 6c: Seasons (seasonal_infos)
  await processSheet(wb, fieldGuide, 'Seasons', 'seasonal_infos', statsMap, async (row) => {
    const circuitSlug = requireString(row.circuitSlug, 'circuitSlug');
    const circuitId = await resolveCircuitId(circuitSlug);
    const season = requireString(row.season, 'season').toLowerCase();

    const fields: Omit<Prisma.SeasonalInfoUncheckedCreateInput, 'circuitId' | 'season'> = omitUndefined({
      status: asTrimmedString(row.status)?.toLowerCase(),
      warningNote: asTrimmedString(row.warningNote),
      tips: asStringList(row.tips),
    });

    const { outcome } = await upsertByLookup(
      () => prisma.seasonalInfo.findFirst({ where: { circuitId, season }, select: { id: true } }),
      (id) =>
        prisma.seasonalInfo.update({
          where: { id },
          data: { circuitId, season, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.seasonalInfo.create({
          data: { circuitId, season, ...fields },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Step 7: Listings (ExclusiveListing)
  await processSheet(wb, fieldGuide, 'Listings', 'ExclusiveListing', statsMap, async (row) => {
    const destinationSlug = requireString(row.destinationSlug, 'destinationSlug');
    const destinationId = await resolveDestinationId(destinationSlug);
    const name = requireString(row.name, 'name');
    const category = requireEnum(row.category, EXCLUSIVE_CATEGORIES, 'category', { caseInsensitive: true });
    const shortDescription = requireString(row.shortDescription, 'shortDescription');

    const fields: Omit<
      Prisma.ExclusiveListingUncheckedCreateInput,
      'id' | 'destinationId' | 'name' | 'category' | 'shortDescription' | 'updatedAt'
    > = omitUndefined({
      description: asTrimmedString(row.description),
      image: asTrimmedString(row.image),
      gallery: asStringList(row.gallery), // String[], not JSON
      address: asTrimmedString(row.address),
      price: asTrimmedString(row.price),
      rating: asNumber(row.rating, 'rating', { min: 0 }),
      phone: asTrimmedString(row.phone),
      whatsapp: asTrimmedString(row.whatsapp),
      website: asTrimmedString(row.website),
      bookingUrl: asTrimmedString(row.bookingUrl),
      displayOrder: asNumber(row.displayOrder, 'displayOrder', { integer: true }),
      isActive: asBoolean(row.isActive, 'isActive'),
    });

    const now = new Date();
    const { outcome } = await upsertByLookup(
      () => prisma.exclusiveListing.findFirst({ where: { destinationId, name }, select: { id: true } }),
      (id) =>
        prisma.exclusiveListing.update({
          where: { id },
          data: { destinationId, name, category, shortDescription, updatedAt: now, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.exclusiveListing.create({
          data: {
            id: randomUUID(),
            destinationId,
            name,
            category,
            shortDescription,
            updatedAt: now,
            ...fields,
          },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Step 8: Marketplace (marketplace_exclusives)
  await processSheet(wb, fieldGuide, 'Marketplace', 'marketplace_exclusives', statsMap, async (row) => {
    const title = requireString(row.title, 'title');
    const price = requireNumber(row.price, 'price', { min: 0 });

    const fields: Omit<Prisma.marketplace_exclusivesUncheckedCreateInput, 'id' | 'title' | 'price' | 'updatedAt'> =
      omitUndefined({
        description: asTrimmedString(row.description),
        discount: asNumber(row.discount, 'discount', { min: 0 }),
        validUntil: asDate(row.validUntil, 'validUntil'),
        imageUrl: asTrimmedString(row.imageUrl),
      });

    const now = new Date();
    const { outcome } = await upsertByLookup(
      () => prisma.marketplace_exclusives.findFirst({ where: { title }, select: { id: true } }),
      (id) =>
        prisma.marketplace_exclusives.update({
          where: { id },
          data: { title, price, updatedAt: now, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.marketplace_exclusives.create({
          data: {
            id: randomUUID(),
            title,
            price,
            updatedAt: now,
            ...fields,
          },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Step 9a: Providers (transport_providers)
  await processSheet(wb, fieldGuide, 'Providers', 'transport_providers', statsMap, async (row) => {
    const name = requireString(row.name, 'name');
    const fields: Omit<Prisma.TransportProviderUncheckedCreateInput, 'name'> = omitUndefined({
      phone: asTrimmedString(row.phone),
      rating: asNumber(row.rating, 'rating', { min: 0 }),
      city: asTrimmedString(row.city),
    });

    const { id, outcome } = await upsertByLookup(
      () => prisma.transportProvider.findFirst({ where: { name }, select: { id: true } }),
      (existingId) =>
        prisma.transportProvider.update({
          where: { id: existingId },
          data: { name, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.transportProvider.create({
          data: { name, ...fields },
          select: { id: true },
        })
    );
    providerIdByName.set(name, id);
    return outcome;
  });

  // Step 9b: Vehicles (vehicle_models)
  await processSheet(wb, fieldGuide, 'Vehicles', 'vehicle_models', statsMap, async (row) => {
    const name = requireString(row.name, 'name');
    const type = requireString(row.type, 'type');
    const fields: Omit<Prisma.VehicleModelUncheckedCreateInput, 'name' | 'type'> = omitUndefined({
      imageUrl: asTrimmedString(row.imageUrl),
      description: asTrimmedString(row.description),
    });

    const { id, outcome } = await upsertByLookup(
      () => prisma.vehicleModel.findFirst({ where: { name }, select: { id: true } }),
      (existingId) =>
        prisma.vehicleModel.update({
          where: { id: existingId },
          data: { name, type, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.vehicleModel.create({
          data: { name, type, ...fields },
          select: { id: true },
        })
    );
    vehicleIdByName.set(name, id);
    return outcome;
  });

  // Step 9c: TransportListings (transport_listings)
  await processSheet(wb, fieldGuide, 'TransportListings', 'transport_listings', statsMap, async (row) => {
    const providerName = requireString(row.providerName, 'providerName');
    const vehicleModelName = requireString(row.vehicleModelName, 'vehicleModelName');
    const providerId = await resolveProviderId(providerName);
    const vehicleModelId = await resolveVehicleId(vehicleModelName);
    const pricePerDay = requireNumber(row.pricePerDay, 'pricePerDay', { min: 0 });
    const fields: Partial<Prisma.TransportListingUncheckedCreateInput> = omitUndefined({
      status: asTrimmedString(row.status),
    });

    const { outcome } = await upsertByLookup(
      () => prisma.transportListing.findFirst({ where: { providerId, vehicleModelId }, select: { id: true } }),
      (id) =>
        prisma.transportListing.update({
          where: { id },
          data: { providerId, vehicleModelId, pricePerDay, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.transportListing.create({
          data: { providerId, vehicleModelId, pricePerDay, ...fields },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Step 10a: QuizVersions (TravelerDNAQuizVersion)
  await processSheet(wb, fieldGuide, 'QuizVersions', 'TravelerDNAQuizVersion', statsMap, async (row) => {
    const version = requireNumber(row.version, 'version', { integer: true });
    const title = requireString(row.title, 'title');
    const fields: Partial<Prisma.TravelerDNAQuizVersionUncheckedCreateInput> = omitUndefined({
      isActive: asBoolean(row.isActive, 'isActive'),
    });

    const existing = await prisma.travelerDNAQuizVersion.findUnique({ where: { version }, select: { id: true } });
    const saved = await prisma.travelerDNAQuizVersion.upsert({
      where: { version },
      create: { id: randomUUID(), version, title, ...fields },
      update: { title, ...fields },
      select: { id: true, version: true },
    });

    quizVersionIdByNum.set(saved.version, saved.id);
    return existing ? 'updated' : 'inserted';
  });

  // Step 10b: QuizQuestions (TravelerDNAQuestion)
  await processSheet(wb, fieldGuide, 'QuizQuestions', 'TravelerDNAQuestion', statsMap, async (row) => {
    const quizVersion = requireNumber(row.quizVersion, 'quizVersion', { integer: true });
    const quizVersionId = await resolveQuizVersionId(quizVersion);
    const order = requireNumber(row.order, 'order', { integer: true });
    const question = requireString(row.question, 'question');

    const fields: Partial<Prisma.TravelerDNAQuestionUncheckedCreateInput> = omitUndefined({
      type: asTrimmedString(row.type),
      emoji: asTrimmedString(row.emoji),
      isActive: asBoolean(row.isActive, 'isActive'),
    });

    const { id, outcome } = await upsertByLookup(
      () => prisma.travelerDNAQuestion.findFirst({ where: { quizVersionId, order }, select: { id: true } }),
      (existingId) =>
        prisma.travelerDNAQuestion.update({
          where: { id: existingId },
          data: { quizVersionId, order, question, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.travelerDNAQuestion.create({
          data: { id: randomUUID(), quizVersionId, order, question, ...fields },
          select: { id: true },
        })
    );

    quizQuestionIdByVerAndOrder.set(`${quizVersion}::${order}`, id);
    return outcome;
  });

  // Step 10c: QuizOptions (TravelerDNAAnswerOption)
  await processSheet(wb, fieldGuide, 'QuizOptions', 'TravelerDNAAnswerOption', statsMap, async (row) => {
    const quizVersion = requireNumber(row.quizVersion, 'quizVersion', { integer: true });
    const questionOrder = requireNumber(row.questionOrder, 'questionOrder', { integer: true });
    const questionId = await resolveQuizQuestionId(quizVersion, questionOrder);
    const order = requireNumber(row.order, 'order', { integer: true });
    const label = requireString(row.label, 'label');
    const signalWeights = requireJsonObject(row.signalWeights, 'signalWeights');

    const fields: Partial<Prisma.TravelerDNAAnswerOptionUncheckedCreateInput> = omitUndefined({
      emoji: asTrimmedString(row.emoji),
    });

    const { outcome } = await upsertByLookup(
      () => prisma.travelerDNAAnswerOption.findFirst({ where: { questionId, order }, select: { id: true } }),
      (existingId) =>
        prisma.travelerDNAAnswerOption.update({
          where: { id: existingId },
          data: { questionId, order, label, signalWeights, ...fields },
          select: { id: true },
        }),
      () =>
        prisma.travelerDNAAnswerOption.create({
          data: { id: randomUUID(), questionId, order, label, signalWeights, ...fields },
          select: { id: true },
        })
    );
    return outcome;
  });

  // Summary output
  const summaryRows = Array.from(statsMap.values());
  console.log('\n📊 Seed Summary:');
  console.table(summaryRows);

  const totals = summaryRows.reduce(
    (acc, row) => ({
      inserted: acc.inserted + row.inserted,
      updated: acc.updated + row.updated,
      skipped: acc.skipped + row.skipped,
    }),
    { inserted: 0, updated: 0, skipped: 0 }
  );
  console.log(
    `✅ Done. Total inserted=${totals.inserted}, updated=${totals.updated}, skipped=${totals.skipped}\n`
  );
}

main()
  .catch((err) => {
    console.error('❌ Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
