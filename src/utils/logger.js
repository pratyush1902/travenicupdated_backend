const winston = require('winston');
const { redactCoordinateStrings, stripCoordinates } = require('./redactCoordinates');

const redactFormat = winston.format((info) => {
  const scrubbed = { ...info };
  if (typeof scrubbed.message === 'string') {
    scrubbed.message = redactCoordinateStrings(scrubbed.message);
  }
  if (typeof scrubbed.stack === 'string') {
    scrubbed.stack = redactCoordinateStrings(scrubbed.stack);
  }
  const splat = scrubbed[Symbol.for('splat')];
  if (Array.isArray(splat)) {
    const cleanSplat = stripCoordinates(splat);
    scrubbed[Symbol.for('splat')] = cleanSplat;
    if (cleanSplat.length && typeof scrubbed.message === 'string' && !scrubbed.message.includes('%')) {
      const extra = cleanSplat
        .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
        .filter(Boolean)
        .join(' ');
      if (extra) scrubbed.message = `${scrubbed.message} ${extra}`;
    }
  }
  return scrubbed;
});

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    redactFormat(),
    winston.format.printf(({ timestamp, level, message, stack }) => {
      return stack
        ? `${timestamp} [${level.toUpperCase()}]: ${message}\n${stack}`
        : `${timestamp} [${level.toUpperCase()}]: ${message}`;
    })
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, stack }) => {
          return stack
            ? `${timestamp} [${level}]: ${message}\n${stack}`
            : `${timestamp} [${level}]: ${message}`;
        })
      ),
    }),
    new winston.transports.File({ filename: 'error.log', level: 'error' }),
  ],
});

module.exports = logger;
