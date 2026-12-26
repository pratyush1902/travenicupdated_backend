const { getLocalClock } = require('./destinationTimezone');

const OSM_DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const DAY_INDEX = { su: 0, sun: 0, sunday: 0, mo: 1, mon: 1, monday: 1, tu: 2, tue: 2, tuesday: 2, we: 3, wed: 3, wednesday: 3, th: 4, thu: 4, thursday: 4, fr: 5, fri: 5, friday: 5, sa: 6, sat: 6, saturday: 6 };

function parseHMToMinutes(hm) {
  if (!hm || typeof hm !== 'string') return null;
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 24 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function expandDaySpec(spec) {
  if (!spec) return null;
  const days = new Set();
  for (const part of spec.split(',')) {
    const clean = part.trim().toLowerCase();
    if (!clean) continue;
    if (clean.includes('-')) {
      const [startRaw, endRaw] = clean.split('-').map((s) => s.trim());
      const start = DAY_INDEX[startRaw];
      const end = DAY_INDEX[endRaw];
      if (start === undefined || end === undefined) return null;
      let idx = start;
      for (let guard = 0; guard < 7; guard++) {
        days.add(idx);
        if (idx === end) break;
        idx = (idx + 1) % 7;
      }
    } else {
      const idx = DAY_INDEX[clean];
      if (idx === undefined) return null;
      days.add(idx);
    }
  }
  return days.size > 0 ? days : null;
}

function parseTimeRangesList(ranges) {
  const parsed = [];
  for (const r of ranges) {
    const parts = String(r || '').trim().split('-');
    if (parts.length !== 2) return null;
    const startMin = parseHMToMinutes(parts[0]);
    const endMin = parseHMToMinutes(parts[1]);
    if (startMin === null || endMin === null) return null;
    parsed.push({
      startMin,
      endMin,
      rawOpen: parts[0].trim(),
      rawClose: parts[1].trim(),
      crossesMidnight: endMin < startMin,
    });
  }
  return parsed;
}

function checkTodayRanges(ranges, currentMin) {
  const windows = parseTimeRangesList(ranges);
  if (!windows) return null;
  for (const w of windows) {
    if (w.crossesMidnight) {
      if (currentMin >= w.startMin) {
        return { match: true, closesAt: w.rawClose, opensAt: w.rawOpen };
      }
    } else if (w.endMin > w.startMin) {
      if (currentMin >= w.startMin && currentMin < w.endMin) {
        return { match: true, closesAt: w.rawClose, opensAt: w.rawOpen };
      }
    } else if (w.startMin === 0 && w.endMin === 1440) {
      return { match: true, closesAt: '24:00', opensAt: '00:00' };
    }
  }
  return { match: false };
}

function checkYesterdayOvernightSpillover(ranges, currentMin) {
  const windows = parseTimeRangesList(ranges);
  if (!windows) return null;
  for (const w of windows) {
    if (w.crossesMidnight && currentMin < w.endMin) {
      return { match: true, closesAt: w.rawClose, opensAt: w.rawOpen };
    }
  }
  return null;
}

/**
 * Evaluate OSM opening_hours string (handles normal & overnight midnight-crossing rules like 18:00-02:00).
 * Unparseable or missing strings return UNKNOWN ("Call to confirm").
 */
function evaluateOsmOpeningHours(openingHoursStr, localClock) {
  if (!openingHoursStr || typeof openingHoursStr !== 'string') {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  const raw = openingHoursStr.trim();
  if (!raw) return { status: 'UNKNOWN', label: 'Call to confirm' };
  if (/^24\/7$/i.test(raw)) {
    return { status: 'OPEN', label: 'Open 24/7' };
  }

  const rules = raw.split(';').map((s) => s.trim()).filter(Boolean);
  const parsedRules = [];
  for (const rule of rules) {
    const match = rule.match(/^(?:([A-Za-z,\-\s]+?)\s+)?(off|closed|24\/7|\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2})*)$/i);
    if (!match) {
      return { status: 'UNKNOWN', label: 'Call to confirm' };
    }
    const daySpec = match[1] ? match[1].trim() : null;
    const rhs = match[2].trim();
    let allowedDays = null;
    if (daySpec) {
      if (/\bPH\b|\bSH\b/i.test(daySpec)) {
        return { status: 'UNKNOWN', label: 'Call to confirm' };
      }
      allowedDays = expandDaySpec(daySpec);
      if (!allowedDays) return { status: 'UNKNOWN', label: 'Call to confirm' };
    }
    parsedRules.push({ allowedDays, rhs });
  }

  // 1. Check yesterday's rules for overnight spillover (e.g., Mon 18:00-02:00 open on Tue 01:00)
  const prevDayIndex = (localClock.dayIndex + 6) % 7;
  let prevRuleRhs = null;
  for (const r of parsedRules) {
    if (!r.allowedDays || r.allowedDays.has(prevDayIndex)) {
      prevRuleRhs = r.rhs;
    }
  }
  if (prevRuleRhs && !/^(off|closed|24\/7)$/i.test(prevRuleRhs)) {
    const spill = checkYesterdayOvernightSpillover(prevRuleRhs.split(','), localClock.minutesFromMidnight);
    if (spill) {
      return { status: 'OPEN', label: `Open now (until ${spill.closesAt})`, closesAt: spill.closesAt };
    }
  }

  // 2. Check today's rules
  let matchedAnyRule = false;
  let finalOpen = null;
  let closesAt = null;
  let opensAt = null;

  for (const r of parsedRules) {
    if (r.allowedDays && !r.allowedDays.has(localClock.dayIndex)) continue;
    matchedAnyRule = true;
    if (/^(off|closed)$/i.test(r.rhs)) {
      finalOpen = false;
      closesAt = null;
    } else if (/^24\/7$/i.test(r.rhs)) {
      finalOpen = true;
      closesAt = '24:00';
    } else {
      const check = checkTodayRanges(r.rhs.split(','), localClock.minutesFromMidnight);
      if (!check) return { status: 'UNKNOWN', label: 'Call to confirm' };
      finalOpen = check.match;
      if (check.match) {
        closesAt = check.closesAt;
      } else {
        opensAt = r.rhs.split(',')[0].split('-')[0].trim();
      }
    }
  }

  if (finalOpen === true) {
    return {
      status: 'OPEN',
      label: closesAt && closesAt !== '24:00' ? `Open now (until ${closesAt})` : 'Open now',
      closesAt,
    };
  }
  if (finalOpen === false || (rules.length > 0 && !matchedAnyRule)) {
    return {
      status: 'CLOSED',
      label: opensAt ? `Closed now (opens ${opensAt})` : 'Closed today',
      opensAt,
    };
  }

  return { status: 'UNKNOWN', label: 'Call to confirm' };
}

const WEEKDAY_KEY_ALIASES = [
  ['sun', 'sunday', 'su'],
  ['mon', 'monday', 'mo'],
  ['tue', 'tues', 'tuesday', 'tu'],
  ['wed', 'wednesday', 'we'],
  ['thu', 'thur', 'thurs', 'thursday', 'th'],
  ['fri', 'friday', 'fr'],
  ['sat', 'saturday', 'sa'],
];

function findWeeklyEntry(hoursObj, dayIndex) {
  if (!hoursObj || typeof hoursObj !== 'object' || Array.isArray(hoursObj)) return undefined;
  const normalized = {};
  for (const [k, v] of Object.entries(hoursObj)) {
    normalized[String(k).trim().toLowerCase()] = v;
  }
  const aliases = WEEKDAY_KEY_ALIASES[dayIndex] || [];
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(normalized, alias)) {
      return normalized[alias];
    }
  }
  return undefined;
}

function entryToRangeStrings(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    const clean = entry.trim().toLowerCase();
    if (!clean || clean === 'closed' || clean === 'off' || clean === '24h' || clean === '24/7' || clean === 'open 24 hours') {
      return null;
    }
    return clean.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (typeof entry === 'object' && !entry.closed && !entry.open24Hours && entry.open && entry.close) {
    return [`${entry.open}-${entry.close}`];
  }
  return null;
}

function evaluateWeeklyJsonHours(hoursObj, localClock) {
  if (!hoursObj || typeof hoursObj !== 'object' || Array.isArray(hoursObj)) {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  // 1. Check yesterday's entry first for shifts passing midnight (e.g., 18:00-02:00)
  const prevDayIndex = (localClock.dayIndex + 6) % 7;
  const prevEntry = findWeeklyEntry(hoursObj, prevDayIndex);
  const prevRanges = entryToRangeStrings(prevEntry);
  if (prevRanges) {
    const spill = checkYesterdayOvernightSpillover(prevRanges, localClock.minutesFromMidnight);
    if (spill) {
      return { status: 'OPEN', label: `Open now (until ${spill.closesAt})`, closesAt: spill.closesAt };
    }
  }

  // 2. Check today's entry
  const entry = findWeeklyEntry(hoursObj, localClock.dayIndex);
  if (entry === undefined || entry === null || entry === '') {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  if (typeof entry === 'string') {
    const clean = entry.trim().toLowerCase();
    if (!clean) return { status: 'UNKNOWN', label: 'Call to confirm' };
    if (clean === 'closed' || clean === 'off') {
      return { status: 'CLOSED', label: 'Closed today' };
    }
    if (clean === '24h' || clean === '24/7' || clean === 'open 24 hours') {
      return { status: 'OPEN', label: 'Open 24 hours', closesAt: null };
    }
    const ranges = clean.split(',').map((s) => s.trim()).filter(Boolean);
    const check = checkTodayRanges(ranges, localClock.minutesFromMidnight);
    if (!check) return { status: 'UNKNOWN', label: 'Call to confirm' };
    if (check.match) {
      return {
        status: 'OPEN',
        label: check.closesAt === '24:00' ? 'Open 24 hours' : `Open now (until ${check.closesAt})`,
        closesAt: check.closesAt,
      };
    }
    const firstOpen = ranges[0]?.split('-')[0]?.trim() || null;
    return {
      status: 'CLOSED',
      label: firstOpen ? `Closed now (opens ${firstOpen})` : 'Closed now',
      opensAt: firstOpen,
    };
  }

  if (typeof entry === 'object') {
    if (entry.closed === true) return { status: 'CLOSED', label: 'Closed today' };
    if (entry.open24Hours === true) return { status: 'OPEN', label: 'Open 24 hours', closesAt: null };
    if (entry.open && entry.close) {
      const check = checkTodayRanges([`${entry.open}-${entry.close}`], localClock.minutesFromMidnight);
      if (!check) return { status: 'UNKNOWN', label: 'Call to confirm' };
      return check.match
        ? { status: 'OPEN', label: `Open now (until ${entry.close})`, closesAt: entry.close }
        : { status: 'CLOSED', label: `Closed now (opens ${entry.open})`, opensAt: entry.open };
    }
  }

  return { status: 'UNKNOWN', label: 'Call to confirm' };
}

function hasOpeningHoursData(record) {
  if (!record || typeof record !== 'object') return false;
  if (record.open24Hours === true) return true;
  if (typeof record.openingTime === 'string' && record.openingTime.trim() && typeof record.closingTime === 'string' && record.closingTime.trim()) {
    return true;
  }
  const oh = record.openingHours;
  if (typeof oh === 'string' && oh.trim().length > 0) return true;
  if (oh && typeof oh === 'object' && !Array.isArray(oh)) {
    return Object.values(oh).some((v) => {
      if (v === null || v === undefined || v === '') return false;
      if (typeof v === 'string') return v.trim().length > 0;
      if (typeof v === 'object') return Boolean(v.closed || v.open24Hours || (v.open && v.close));
      return false;
    });
  }
  return false;
}

function isWeekdayClosed(closedDays, dayShort) {
  if (!Array.isArray(closedDays) || closedDays.length === 0) return false;
  const target = String(dayShort || '').toLowerCase();
  return closedDays.some((d) => {
    const clean = String(d || '').trim().toLowerCase();
    if (!clean || clean === 'none') return false;
    return clean.startsWith(target) || target.startsWith(clean);
  });
}

/**
 * Evaluate opening status for a Travenic Place, ExclusiveListing, TravelSpot record
 * OR an hours string/weekly JSON object (supporting midnight-crossing shifts).
 */
function evaluatePlaceOpeningStatus({
  openingHours = null,
  open24Hours = false,
  openingTime = null,
  closingTime = null,
  closedDays = null,
  timeZone = 'Asia/Kolkata',
  now = new Date(),
} = {}) {
  if (open24Hours === true) {
    return { status: 'OPEN', label: 'Open 24 hours', closesAt: null };
  }

  const localClock = getLocalClock(timeZone, now);

  if (openingHours) {
    if (typeof openingHours === 'object') {
      return evaluateWeeklyJsonHours(openingHours, localClock);
    }
    return evaluateOsmOpeningHours(openingHours, localClock);
  }

  // Legacy TravelSpot openingTime/closingTime + closedDays (with midnight-crossing spillover check)
  if (!openingTime && !closingTime) {
    if (isWeekdayClosed(closedDays, localClock.weekdayShort)) {
      return { status: 'CLOSED', label: 'Closed today' };
    }
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  const startMin = parseHMToMinutes(openingTime);
  const endMin = parseHMToMinutes(closingTime);
  if (startMin === null || endMin === null) {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  const prevDayShort = OSM_DAYS[(localClock.dayIndex + 6) % 7];
  if (endMin < startMin && localClock.minutesFromMidnight < endMin && !isWeekdayClosed(closedDays, prevDayShort)) {
    return { status: 'OPEN', label: `Open now (until ${closingTime})`, closesAt: closingTime };
  }

  if (isWeekdayClosed(closedDays, localClock.weekdayShort)) {
    return { status: 'CLOSED', label: 'Closed today' };
  }

  const rangeRes = checkTodayRanges([`${openingTime}-${closingTime}`], localClock.minutesFromMidnight);
  if (!rangeRes) return { status: 'UNKNOWN', label: 'Call to confirm' };

  return rangeRes.match
    ? { status: 'OPEN', label: `Open now (until ${closingTime})`, closesAt: closingTime }
    : { status: 'CLOSED', label: `Closed now (opens ${openingTime})`, opensAt: openingTime };
}

module.exports = {
  OSM_DAYS,
  evaluateOsmOpeningHours,
  evaluateWeeklyJsonHours,
  hasOpeningHoursData,
  evaluatePlaceOpeningStatus,
};
