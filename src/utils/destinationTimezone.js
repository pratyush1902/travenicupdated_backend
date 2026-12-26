/**
 * Destination-aware timezone resolution & local clock helpers.
 * Never defaults international destinations outside India to Asia/Kolkata.
 */

const INDIA_STATES_AND_CITIES = new Set([
  'india', 'bihar', 'patna', 'meghalaya', 'shillong', 'cherrapunji', 'sohra',
  'rajasthan', 'jaipur', 'udaipur', 'jodhpur', 'jaisalmer', 'assam', 'guwahati',
  'kaziranga', 'arunachal pradesh', 'tawang', 'sikkim', 'gangtok', 'himachal pradesh',
  'manali', 'shimla', 'dharamshala', 'goa', 'kerala', 'kochi', 'munnar', 'delhi',
  'mumbai', 'bengaluru', 'bangalore', 'kolkata', 'chennai', 'hyderabad', 'varanasi',
  'rishikesh', 'haridwar', 'ladakh', 'leh', 'uttarakhand', 'tamil nadu', 'darjeeling',
  'dawki', 'mawlynnong', 'kohima', 'nagaland', 'mizoram', 'tripura',
]);

const KNOWN_INTERNATIONAL_TIMEZONES = {
  kathmandu: 'Asia/Kathmandu',
  pokhara: 'Asia/Kathmandu',
  nepal: 'Asia/Kathmandu',
  thimphu: 'Asia/Thimphu',
  paro: 'Asia/Thimphu',
  bhutan: 'Asia/Thimphu',
  dhaka: 'Asia/Dhaka',
  bangladesh: 'Asia/Dhaka',
  colombo: 'Asia/Colombo',
  'sri lanka': 'Asia/Colombo',
  bangkok: 'Asia/Bangkok',
  phuket: 'Asia/Bangkok',
  chiangmai: 'Asia/Bangkok',
  thailand: 'Asia/Bangkok',
  hanoi: 'Asia/Bangkok',
  vietnam: 'Asia/Bangkok',
  singapore: 'Asia/Singapore',
  kualalumpur: 'Asia/Kuala_Lumpur',
  malaysia: 'Asia/Kuala_Lumpur',
  bali: 'Asia/Makassar',
  indonesia: 'Asia/Jakarta',
  dubai: 'Asia/Dubai',
  abudhabi: 'Asia/Dubai',
  uae: 'Asia/Dubai',
  doha: 'Asia/Qatar',
  london: 'Europe/London',
  uk: 'Europe/London',
  'united kingdom': 'Europe/London',
  paris: 'Europe/Paris',
  france: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  germany: 'Europe/Berlin',
  zurich: 'Europe/Zurich',
  tokyo: 'Asia/Tokyo',
  japan: 'Asia/Tokyo',
  seoul: 'Asia/Seoul',
  sydney: 'Australia/Sydney',
  newyork: 'America/New_York',
  'new york': 'America/New_York',
  sanfrancisco: 'America/Los_Angeles',
  'san francisco': 'America/Los_Angeles',
};

function isCoordinateInIndiaBox(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  return lat >= 6.5 && lat <= 37.5 && lng >= 68.0 && lng <= 97.5;
}

function estimateEtcGmtTimezone(lng) {
  if (typeof lng !== 'number' || !Number.isFinite(lng)) return 'UTC';
  const offsetHours = Math.round(lng / 15);
  if (offsetHours === 0) return 'UTC';
  // Etc/GMT signs are inverted per IANA convention
  return offsetHours > 0 ? `Etc/GMT-${offsetHours}` : `Etc/GMT+${Math.abs(offsetHours)}`;
}

/**
 * Determine the destination's IANA time zone.
 * - Uses explicit timezone if provided on metadata.
 * - Resolves known cities/countries explicitly (India -> Asia/Kolkata).
 * - For places outside India without an exact match, derives an offset timezone
 *   from longitude or falls back to UTC — NEVER defaults non-India to Asia/Kolkata.
 */
function getDestinationTimezone({
  timezone = null,
  destinationName = null,
  stateName = null,
  country = null,
  lat = null,
  lng = null,
} = {}) {
  if (timezone && typeof timezone === 'string') {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
      return timezone;
    } catch {
      // fall through if invalid IANA zone string
    }
  }

  const candidates = [destinationName, stateName, country]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());

  for (const val of candidates) {
    const compact = val.replace(/\s+/g, '');
    if (KNOWN_INTERNATIONAL_TIMEZONES[val]) return KNOWN_INTERNATIONAL_TIMEZONES[val];
    if (KNOWN_INTERNATIONAL_TIMEZONES[compact]) return KNOWN_INTERNATIONAL_TIMEZONES[compact];
    if (INDIA_STATES_AND_CITIES.has(val)) return 'Asia/Kolkata';
  }

  if (typeof lat === 'number' && typeof lng === 'number') {
    if (isCoordinateInIndiaBox(lat, lng)) {
      return 'Asia/Kolkata';
    }
    return estimateEtcGmtTimezone(lng);
  }

  return 'UTC';
}

const WEEKDAY_MAP = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getLocalClock(timeZone = 'UTC', now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dateObj);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const rawHour = Number.parseInt(map.hour, 10);
  const hour = Number.isFinite(rawHour) ? (rawHour === 24 ? 0 : rawHour) : 0;
  const minute = Number.parseInt(map.minute, 10) || 0;
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const weekdayShort = (map.weekday || 'Mon').slice(0, 3);

  return {
    timeZone,
    hhmm,
    minutesFromMidnight: hour * 60 + minute,
    weekdayShort,
    dayIndex: WEEKDAY_MAP[weekdayShort] ?? 1,
    isoDate: `${map.year}-${map.month}-${map.day}`,
  };
}

module.exports = {
  getDestinationTimezone,
  getLocalClock,
};
