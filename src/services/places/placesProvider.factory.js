function createPlacesProvider() {
  return {
    name: 'db_only',
    async searchNearby() {
      return {
        places: [],
        provider: 'db_only',
        attribution: 'Travenic Verified Database',
      };
    },
  };
}

module.exports = { createPlacesProvider };
