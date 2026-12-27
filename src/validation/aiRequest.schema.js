const { z } = require('zod');

const MAX_TRIP_LENGTH = 21;

const travelTypeSchema = z.union([
    z.string().min(1).max(100),
    z.array(z.string().min(1).max(50)).min(1).max(10),
]);

const baseFields = {
    circuitId: z.string().max(64).optional(),
    destinationId: z.string().max(64).optional(),
    tripId: z.string().max(64).optional(),
};

// POST body: destinationIds is an array, numbers are real numbers
const generateBodySchema = z.object({
    ...baseFields,
    destinationIds: z.array(z.string().max(64)).max(10).optional(),
    tripLength: z.coerce.number().int().min(1).max(MAX_TRIP_LENGTH),
    travelerCount: z.coerce.number().int().min(1).max(20).optional(),
}).refine(
    d => d.circuitId || d.destinationId || (d.destinationIds && d.destinationIds.length > 0),
    { message: 'One of circuitId, destinationId or destinationIds is required' }
);

// GET query: everything arrives as strings; destinationIds is comma-separated
const streamQuerySchema = z.object({
    ...baseFields,
    destinationIds: z.string().max(700).optional(),
    tripLength: z.coerce.number().int().min(1).max(MAX_TRIP_LENGTH),
    travelerCount: z.coerce.number().int().min(1).max(20).optional(),
});

function formatZodError(error) {
    return error.errors.map(e => (e.path.length ? `${e.path.join('.')}: ${e.message}` : e.message)).join('; ');
}

module.exports = { generateBodySchema, streamQuerySchema, formatZodError, MAX_TRIP_LENGTH };
