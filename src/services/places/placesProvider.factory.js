const VTM_LIVE_CONFIG = require('../../config/vtmLive.config');
const { OverpassPlacesProvider } = require('./overpassPlaces.provider');

function createPlacesProvider({ providerName = null, httpPost = null } = {}) {
  const resolved = (providerName || process.env.PLACES_PROVIDER || VTM_LIVE_CONFIG.placesProvider || 'overpass').toLowerCase();

  if (resolved === 'google') {
    throw new Error(
      'Google Places (New) adapter is not built yet (awaiting Phase 2 Part B review/approval). Set PLACES_PROVIDER=overpass for development.'
    );
  }

  return new OverpassPlacesProvider(httpPost ? { httpPost } : undefined);
}

module.exports = { createPlacesProvider };
