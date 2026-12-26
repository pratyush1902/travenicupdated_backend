const SENSITIVE_KEY_PATTERN = /^(lat|lng|lon|latitude|longitude|coords|coordinates|accuracy|rawlocation|latlng|geopoint)$/i;
const OBJECT_COORD_KEYS = new Set(['lat', 'lng', 'lon', 'latitude', 'longitude', 'coords', 'coordinates']);

function hasNestedCoordinateFields(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return Object.keys(obj).some((k) => OBJECT_COORD_KEYS.has(k.toLowerCase()));
}

/**
 * Recursively strip coordinate and precision fields from nested objects and arrays.
 */
function stripCoordinates(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripCoordinates(item));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue;
      if (/^(location|point|position|origin|destination)$/i.test(key) && hasNestedCoordinateFields(val)) {
        continue;
      }
      clean[key] = stripCoordinates(val);
    }
    return clean;
  }
  if (typeof value === 'string') {
    return redactCoordinateStrings(value);
  }
  return value;
}

/**
 * Scrub coordinates from OSRM URLs, Overpass queries, labeled lat/lng values,
 * and decimal lat,lng pairs inside log/error/prompt strings.
 */
function redactCoordinateStrings(input) {
  if (typeof input !== 'string') return input;
  let text = input;

  // OSRM route/table URL coordinate segments
  text = text.replace(
    /(\/(?:route|table|nearest|match)\/v1\/[a-z]+\/)([^?\s"']+)/gi,
    '$1[REDACTED_COORDS]'
  );

  // Overpass around:radius,lat,lng
  text = text.replace(
    /(around:\s*\d+(?:\.\d+)?)\s*,\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?/gi,
    '$1,[REDACTED_COORDS]'
  );

  // Explicit key=value or key: value coordinates
  text = text.replace(
    /(\b(?:lat|lng|lon|latitude|longitude)\b\s*["']?\s*[:=]\s*["']?)-?\d+(?:\.\d+)?/gi,
    '$1[REDACTED]'
  );

  // High-precision coordinate pairs like 25.5941, 85.1376 or 25.5941,85.1376
  text = text.replace(
    /(^|[\s(@:[="'])(-?(?:[1-8]?\d|90)\.\d{3,})\s*,\s*(-?(?:1[0-7]\d|\d?\d)\.\d{3,})(?=[\s)\];,"'&?.!]|$)/g,
    '$1[REDACTED_COORDS]'
  );

  return text;
}

function sanitizeErrorMessage(errOrMsg) {
  if (!errOrMsg) return 'Unexpected error';
  const raw = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg.message || String(errOrMsg));
  return redactCoordinateStrings(raw);
}

module.exports = {
  SENSITIVE_KEY_PATTERN,
  stripCoordinates,
  redactCoordinateStrings,
  sanitizeErrorMessage,
};
