/**
 * Pluggable Places Provider interface for external nearby place searches
 * (e.g., Overpass in dev, Google Places (New) in planned production).
 */

class PlacesProvider {
  constructor(name = 'base') {
    this.name = name;
  }

  /**
   * @param {Object} params
   * @param {string} params.category - food|atm|fuel|toilet|pharmacy|hospital|activity|spot
   * @param {string|null} [params.query]
   * @param {number} params.lat
   * @param {number} params.lng
   * @param {number} params.radiusMeters
   * @param {number} [params.limit]
   * @param {number} [params.timeoutMs]
   * @returns {Promise<{ places: Array<Object>, attribution: string, provider: string }>}
   */
  // eslint-disable-next-line no-unused-vars
  async searchNearby(params) {
    throw new Error('PlacesProvider.searchNearby() must be implemented by subclass.');
  }
}

module.exports = { PlacesProvider };
