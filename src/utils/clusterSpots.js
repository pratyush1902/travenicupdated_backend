const { haversineDistance } = require('./dist');
const calculateDistance = haversineDistance;

/**
 * Calculates the geographic centroid of a group of spots.
 */
function calculateCentroid(spots) {
  if (spots.length === 0) return { latitude: 0, longitude: 0 };
  const sum = spots.reduce((acc, spot) => {
    acc.lat += spot.latitude;
    acc.lng += spot.longitude;
    return acc;
  }, { lat: 0, lng: 0 });
  
  return {
    latitude: sum.lat / spots.length,
    longitude: sum.lng / spots.length
  };
}

/**
 * Clusters spots where distance between spot and cluster centroid is < maxDistanceKm.
 * 
 * @param {Array} spots - Array of TravelSpot objects.
 * @param {number} maxDistanceKm - Maximum distance from centroid to include a spot.
 * @returns {Array} - Array of clusters [{ centroid, spots, priorityScore }]
 */
function clusterSpotsByDistance(spots, maxDistanceKm = 15) {
  if (spots.length === 0) return [];

  const clusters = [];

  // Sort spots by priority initially to seed clusters with high-value points
  const sortedSpots = [...spots].sort((a, b) => b.priorityScore - a.priorityScore);

  sortedSpots.forEach(spot => {
    let assigned = false;

    // Try to find a cluster whose centroid is close to this spot
    for (const cluster of clusters) {
      const dist = calculateDistance(
        spot.latitude, spot.longitude,
        cluster.centroid.latitude, cluster.centroid.longitude
      );

      if (dist < maxDistanceKm) {
        cluster.spots.push(spot);
        // Re-calculate centroid after adding a new spot
        cluster.centroid = calculateCentroid(cluster.spots);
        assigned = true;
        break;
      }
    }

    // If not close to any cluster, start a new one
    if (!assigned) {
      clusters.push({
        centroid: { latitude: spot.latitude, longitude: spot.longitude },
        spots: [spot],
        priorityScore: 0 // Will calculate later
      });
    }
  });

  // Calculate combined priority score for each cluster and sort them
  clusters.forEach(cluster => {
    const totalPriority = cluster.spots.reduce((sum, s) => sum + s.priorityScore, 0);
    cluster.priorityScore = totalPriority / cluster.spots.length;
  });

  // Sort clusters by average priority score descending
  return clusters.sort((a, b) => b.priorityScore - a.priorityScore);
}

module.exports = { clusterSpotsByDistance, calculateDistance };
