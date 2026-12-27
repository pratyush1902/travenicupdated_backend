const axios = require('axios');
const logger = require('../utils/logger');

// Open-Meteo: free, keyless. Short in-memory cache since forecasts don't
// change minute-to-minute.
const cache = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000;

const WMO = {
    0: 'clear skies', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
    45: 'fog', 48: 'freezing fog',
    51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle',
    61: 'light rain', 63: 'rain', 65: 'heavy rain',
    71: 'light snow', 73: 'snow', 75: 'heavy snow',
    80: 'rain showers', 81: 'rain showers', 82: 'violent rain showers',
    95: 'thunderstorms', 96: 'thunderstorms with hail',
};

/**
 * Today's forecast for coordinates: { condition, maxTempC, minTempC,
 * rainChancePct, isWet, advice } or null when unavailable.
 */
async function getTodayForecast(lat, lng) {
    if (lat == null || lng == null) return null;
    const key = `${Math.round(lat * 100)}:${Math.round(lng * 100)}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;

    try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1&timezone=auto`;
        const { data } = await axios.get(url, { timeout: 5000 });
        const daily = data?.daily;
        if (!daily?.weather_code) return null;

        const code = daily.weather_code[0];
        const rain = daily.precipitation_probability_max?.[0] ?? 0;
        const isWet = rain >= 50 || [61, 63, 65, 80, 81, 82, 95, 96].includes(code);

        const forecast = {
            condition: WMO[code] || 'mixed conditions',
            maxTempC: Math.round(daily.temperature_2m_max?.[0] ?? 0),
            minTempC: Math.round(daily.temperature_2m_min?.[0] ?? 0),
            rainChancePct: rain,
            isWet,
            advice: isWet
                ? 'Rain likely — pack a poncho and keep indoor spots as backups.'
                : rain >= 25
                    ? 'Slight chance of showers — a light rain layer won\'t hurt.'
                    : 'Looks like good exploring weather.',
        };

        cache.set(key, { at: Date.now(), data: forecast });
        return forecast;
    } catch (err) {
        logger.warn('Weather forecast unavailable:', err.message);
        return null;
    }
}

module.exports = { getTodayForecast };
