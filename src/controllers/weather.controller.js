const axios = require('axios');
const logger = require('../utils/logger');
const { safeGet, safeSet } = require('../config/redis');

// GET /weather?lat=&lng=
async function getCurrentWeather(req, res) {
  try {
    const { lat, lng } = req.query;

    if (!lat || !lng) {
      return res.status(400).json({ error: 'Latitude and longitude are required.' });
    }

    // Check Redis cache (1 hour TTL)
    const cacheKey = `weather:${parseFloat(lat).toFixed(2)}:${parseFloat(lng).toFixed(2)}`;
    const cached = await safeGet(cacheKey);
    if (cached) {
      return res.json(JSON.parse(cached));
    }

    // Use Open-Meteo API (free, no key needed)
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
    const response = await axios.get(url, { timeout: 5000 });
    const current = response.data.current;

    const weatherCodes = {
      0: { condition: 'Clear Sky', icon: '01d', description: 'Perfect for exploration' },
      1: { condition: 'Mainly Clear', icon: '02d', description: 'Great weather ahead' },
      2: { condition: 'Partly Cloudy', icon: '03d', description: 'Comfortable sightseeing weather' },
      3: { condition: 'Overcast', icon: '04d', description: 'Cool and cloudy' },
      45: { condition: 'Foggy', icon: '50d', description: 'Reduced visibility, be cautious' },
      48: { condition: 'Rime Fog', icon: '50d', description: 'Foggy conditions, stay warm' },
      51: { condition: 'Light Drizzle', icon: '09d', description: 'Carry an umbrella' },
      53: { condition: 'Moderate Drizzle', icon: '09d', description: 'Rain gear recommended' },
      61: { condition: 'Slight Rain', icon: '10d', description: 'Light rain, umbrella needed' },
      63: { condition: 'Moderate Rain', icon: '10d', description: 'Expect rain, plan accordingly' },
      65: { condition: 'Heavy Rain', icon: '10d', description: 'Heavy rain, indoor spots recommended' },
      71: { condition: 'Slight Snow', icon: '13d', description: 'Light snowfall, dress warmly' },
      80: { condition: 'Rain Showers', icon: '09d', description: 'Intermittent showers' },
      95: { condition: 'Thunderstorm', icon: '11d', description: 'Thunderstorms, avoid open areas' },
    };

    const code = current.weather_code;
    const weather = weatherCodes[code] || { condition: 'Unknown', icon: '01d', description: 'Check locally' };

    const result = {
      temp: Math.round(current.temperature_2m),
      condition: weather.condition,
      humidity: current.relative_humidity_2m,
      windSpeed: Math.round(current.wind_speed_10m),
      icon: weather.icon,
      description: weather.description,
      weatherCode: code,
    };

    // Cache for 1 hour
    await safeSet(cacheKey, JSON.stringify(result), 3600);

    return res.status(200).json(result);
  } catch (error) {
    logger.error('getCurrentWeather error:', error.message);
    // Graceful fallback
    return res.status(200).json({
      temp: 28,
      condition: 'Pleasant',
      humidity: 55,
      windSpeed: 8,
      icon: '02d',
      description: 'Weather data temporarily unavailable',
    });
  }
}

module.exports = { getCurrentWeather };
