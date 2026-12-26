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

function isTimeInRanges(ranges, currentMin) {
  for (const r of ranges) {
    const parts = r.trim().split('-');
    if (parts.length !== 2) return null;
    const startMin = parseHMToMinutes(parts[0]);
    const endMin = parseHMToMinutes(parts[1]);
    if (startMin === null || endMin === null) return null;

    if (endMin > startMin) {
      if (currentMin >= startMin && currentMin < endMin) {
        return { match: true, closesAt: parts[1].trim(), opensAt: parts[0].trim() };
      }
    } else if (endMin < startMin) {
      // Crosses midnight e.g. 18:00-02:00
      if (currentMin >= startMin || currentMin < endMin) {
        return { match: true, closesAt: parts[1].trim(), opensAt: parts[0].trim() };
      }
    } else if (startMin === 0 && endMin === 1440) {
      return { match: true, closesAt: '24:00', opensAt: '00:00' };
    }
  }
  return { match: false };
}

/**
 * Evaluate OSM opening_hours string (handles common real-world rules).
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
  let matchedAnyRule = false;
  let finalOpen = null;
  let closesAt = null;
  let opensAt = null;

  for (const rule of rules) {
    // Pattern: optional days followed by time ranges or off/closed
    const match = rule.match(/^(?:([A-Za-z,\-\s]+?)\s+)?(off|closed|24\/7|\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2})*)$/i);
    if (!match) {
      return { status: 'UNKNOWN', label: 'Call to confirm' };
    }

    const daySpec = match[1] ? match[1].trim() : null;
    const rhs = match[2].trim();

    if (daySpec) {
      // Ignore public holiday qualifiers like PH by returning UNKNOWN unless pure days
      if (/\bPH\b|\bSH\b/i.test(daySpec)) {
        return { status: 'UNKNOWN', label: 'Call to confirm' };
      }
      const allowedDays = expandDaySpec(daySpec);
      if (!allowedDays) return { status: 'UNKNOWN', label: 'Call to confirm' };
      if (!allowedDays.has(localClock.dayIndex)) {
        continue;
      }
    }

    matchedAnyRule = true;
    if (/^(off|closed)$/i.test(rhs)) {
      finalOpen = false;
      closesAt = null;
    } else if (/^24\/7$/i.test(rhs)) {
      finalOpen = true;
      closesAt = '24:00';
    } else {
      const check = isTimeInRanges(rhs.split(','), localClock.minutesFromMidnight);
      if (!check) return { status: 'UNKNOWN', label: 'Call to confirm' };
      finalOpen = check.match;
      if (check.match) {
        closesAt = check.closesAt;
      } else {
        opensAt = rhs.split(',')[0].split('-')[0].trim();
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

/**
 * Evaluate opening status for a Travenic TravelSpot record (openingTime, closingTime, closedDays)
 * OR an external OSM opening_hours string.
 */
function evaluatePlaceOpeningStatus({
  openingHours = null,
  openingTime = null,
  closingTime = null,
  closedDays = null,
  timeZone = 'Asia/Kolkata',
  now = new Date(),
} = {}) {
  const localClock = getLocalClock(timeZone, now);

  if (openingHours) {
    return evaluateOsmOpeningHours(openingHours, localClock);
  }

  // TravelSpot format
  if (Array.isArray(closedDays) && closedDays.length > 0) {
    const todayShort = localClock.weekdayShort.toLowerCase();
    const isClosedDay = closedDays.some((d) => {
      const clean = String(d || '').trim().toLowerCase();
      return clean.startsWith(todayShort) || todayShort.startsWith(clean);
    });
    if (isClosedDay) {
      return { status: 'CLOSED', label: 'Closed today' };
    }
  }

  if (!openingTime && !closingTime) {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  const startMin = parseHMToMinutes(openingTime);
  const endMin = parseHMToMinutes(closingTime);
  if (startMin === null || endMin === null) {
    return { status: 'UNKNOWN', label: 'Call to confirm' };
  }

  const rangeRes = isTimeInRanges([`${openingTime}-${closingTime}`], localClock.minutesFromMidnight);
  if (!rangeRes) return { status: 'UNKNOWN', label: 'Call to confirm' };

  return rangeRes.match
    ? { status: 'OPEN', label: `Open now (until ${closingTime})`, closesAt: closingTime }
    : { status: 'CLOSED', label: `Closed now (opens ${openingTime})`, opensAt: openingTime };
}

module.exports = {
  OSM_DAYS,
  evaluateOsmOpeningHours,
  evaluatePlaceOpeningStatus,
};
