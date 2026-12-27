const prisma = require('../config/database');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const logger = require('../utils/logger');
const { checkTripFeatureAccess } = require('../services/entitlement.service');
const fs = require('fs');
const path = require('path');

const genAI = new GoogleGenerativeAI(process.env.GOOGLE_AI_API_KEY);

// ─── AI Parsing Prompt ────────────────────────────────────────────────────────

const PARSE_PROMPT = `You are a booking extraction AI. Extract all booking details from the provided text or image.
Return ONLY a valid JSON object with these exact fields (use null for any missing field):
{
  "type": one of "FLIGHT" | "HOTEL" | "HOSTEL" | "TRAIN" | "BUS" | "CAB" | "FERRY" | "EXPERIENCE" | "OTHER",
  "platform": "Platform name e.g. Airbnb, IRCTC, MakeMyTrip, Booking.com, IndiGo, GoIbibo, etc.",
  "title": "A short descriptive title e.g. IndiGo 6E-201 Delhi to Shillong or Hotel Polo Towers Shillong",
  "confirmationNo": "Booking reference / PNR / Reservation ID",
  "checkIn": "ISO 8601 datetime string or null (for hotels/stays)",
  "checkOut": "ISO 8601 datetime string or null",
  "departureTime": "ISO 8601 datetime string or null (for transport)",
  "arrivalTime": "ISO 8601 datetime string or null",
  "fromLocation": "Departure city/airport/station or null",
  "toLocation": "Destination city/airport/station or null",
  "guestName": "Primary guest/passenger name or null",
  "numberOfGuests": integer or null,
  "totalAmount": float amount or null,
  "currency": "INR" or other currency code,
  "status": "CONFIRMED" | "CANCELLED" | "PENDING"
}
Return ONLY the JSON, no explanation.`;

// ─── Helper: Auto-assign to trip day ─────────────────────────────────────────

async function autoAssignDay(tripId, booking) {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      select: { startDate: true, endDate: true }
    });
    if (!trip) return null;

    const start = new Date(trip.startDate);
    const checkDate = booking.checkIn || booking.departureTime;
    if (!checkDate) return null;

    const bookingDate = new Date(checkDate);
    const diffMs = bookingDate - start;
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays >= 0) return diffDays + 1;
    return null;
  } catch (e) {
    return null;
  }
}

// ─── POST /api/v1/trips/:tripId/bookings/import ───────────────────────────────

async function importBooking(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId || req.user.id;
    const { text, imageUrl, dayNumber } = req.body;

    if (!text && !imageUrl) {
      return res.status(400).json({ error: 'Provide either text or imageUrl to import a booking.' });
    }

    // Verify trip belongs to user
    const trip = await prisma.trip.findFirst({
      where: { id: tripId, userId }
    });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const featureGate = await checkTripFeatureAccess(userId, tripId, 'AI Booking Import');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

    let parsed;

    if (imageUrl) {
      // Vision-based parse using Gemini 1.5 Flash
      const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

      let imagePart;
      if (imageUrl.startsWith('data:')) {
        // Base64 data URL
        const matches = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!matches) return res.status(400).json({ error: 'Invalid base64 image.' });
        imagePart = { inlineData: { mimeType: matches[1], data: matches[2] } };
      } else {
        // URL-based image
        imagePart = { fileData: { mimeType: 'image/jpeg', fileUri: imageUrl } };
      }

      const result = await model.generateContent([PARSE_PROMPT, imagePart]);
      let raw = result.response.text().trim();
      raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
      parsed = JSON.parse(raw);
    } else {
      // Text-based parse
      const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
      const result = await model.generateContent(`${PARSE_PROMPT}\n\nBooking text:\n${text}`);
      let raw = result.response.text().trim();
      raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
      parsed = JSON.parse(raw);
    }

    // Auto-assign day if not manually set
    const assignedDay = dayNumber || await autoAssignDay(tripId, parsed);

    const booking = await prisma.externalBooking.create({
      data: {
        tripId,
        userId,
        type: parsed.type || 'OTHER',
        platform: parsed.platform || null,
        title: parsed.title || 'Imported Booking',
        confirmationNo: parsed.confirmationNo || null,
        checkIn: parsed.checkIn ? new Date(parsed.checkIn) : null,
        checkOut: parsed.checkOut ? new Date(parsed.checkOut) : null,
        departureTime: parsed.departureTime ? new Date(parsed.departureTime) : null,
        arrivalTime: parsed.arrivalTime ? new Date(parsed.arrivalTime) : null,
        fromLocation: parsed.fromLocation || null,
        toLocation: parsed.toLocation || null,
        guestName: parsed.guestName || null,
        numberOfGuests: parsed.numberOfGuests || null,
        totalAmount: parsed.totalAmount || null,
        currency: parsed.currency || 'INR',
        status: parsed.status || 'CONFIRMED',
        dayNumber: assignedDay,
        rawText: text || null,
        screenshotUrl: imageUrl && !imageUrl.startsWith('data:') ? imageUrl : null,
        notes: null,
      }
    });

    return res.status(201).json({ booking, parsed });
  } catch (err) {
    logger.error('importBooking error:', err.message);
    return res.status(500).json({ error: 'Failed to import booking. Please check the text/image and try again.' });
  }
}

// ─── GET /api/v1/trips/:tripId/bookings ──────────────────────────────────────

async function getBookings(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId || req.user.id;

    const trip = await prisma.trip.findFirst({ where: { id: tripId, userId } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const externalBookings = await prisma.externalBooking.findMany({
      where: { tripId },
      orderBy: [{ dayNumber: 'asc' }, { createdAt: 'asc' }]
    });

    const nativeBookings = await prisma.booking.findMany({
      where: { tripId, userId },
      include: { activity: true },
      orderBy: { createdAt: 'asc' }
    });

    const normalizedNative = nativeBookings.map(b => ({
      id: b.id,
      isExternal: false,
      type: b.activity ? 'EXPERIENCE' : 'OTHER',
      platform: 'Travenic',
      title: b.activity ? b.activity.title : 'Travenic Booking',
      confirmationNo: b.bookingRef,
      checkIn: null,
      checkOut: null,
      departureTime: null,
      arrivalTime: null,
      fromLocation: null,
      toLocation: null,
      guestName: null,
      numberOfGuests: b.numberOfPersons,
      totalAmount: b.totalAmount,
      currency: 'INR',
      status: b.status,
      dayNumber: null,
      notes: null,
    }));

    const normalizedExternal = externalBookings.map(b => ({
      ...b,
      isExternal: true
    }));

    return res.json([...normalizedExternal, ...normalizedNative]);
  } catch (err) {
    logger.error('getBookings error:', err.message);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── PATCH /api/v1/trips/:tripId/bookings/:id ────────────────────────────────

async function updateBooking(req, res) {
  try {
    const { tripId, id } = req.params;
    const userId = req.user.userId || req.user.id;

    const trip = await prisma.trip.findFirst({ where: { id: tripId, userId }, select: { id: true } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const existing = await prisma.externalBooking.findFirst({ where: { id, tripId } });
    if (!existing) return res.status(404).json({ error: 'Booking not found.' });

    const { type, platform, title, confirmationNo, checkIn, checkOut, departureTime, arrivalTime,
      fromLocation, toLocation, guestName, numberOfGuests, totalAmount, currency, status, dayNumber, notes } = req.body;

    const updated = await prisma.externalBooking.update({
      where: { id },
      data: {
        ...(type && { type }),
        ...(platform !== undefined && { platform }),
        ...(title && { title }),
        ...(confirmationNo !== undefined && { confirmationNo }),
        ...(checkIn !== undefined && { checkIn: checkIn ? new Date(checkIn) : null }),
        ...(checkOut !== undefined && { checkOut: checkOut ? new Date(checkOut) : null }),
        ...(departureTime !== undefined && { departureTime: departureTime ? new Date(departureTime) : null }),
        ...(arrivalTime !== undefined && { arrivalTime: arrivalTime ? new Date(arrivalTime) : null }),
        ...(fromLocation !== undefined && { fromLocation }),
        ...(toLocation !== undefined && { toLocation }),
        ...(guestName !== undefined && { guestName }),
        ...(numberOfGuests !== undefined && { numberOfGuests }),
        ...(totalAmount !== undefined && { totalAmount: totalAmount ? parseFloat(totalAmount) : null }),
        ...(currency && { currency }),
        ...(status && { status }),
        ...(dayNumber !== undefined && { dayNumber }),
        ...(notes !== undefined && { notes }),
        updatedAt: new Date(),
      }
    });

    return res.json(updated);
  } catch (err) {
    logger.error('updateBooking error:', err.message);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── DELETE /api/v1/trips/:tripId/bookings/:id ───────────────────────────────

async function deleteBooking(req, res) {
  try {
    const { tripId, id } = req.params;
    const userId = req.user.userId || req.user.id;

    const trip = await prisma.trip.findFirst({ where: { id: tripId, userId }, select: { id: true } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const existing = await prisma.externalBooking.findFirst({ where: { id, tripId } });
    if (!existing) return res.status(404).json({ error: 'Booking not found.' });

    await prisma.externalBooking.delete({ where: { id } });
    return res.json({ success: true });
  } catch (err) {
    logger.error('deleteBooking error:', err.message);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── POST /api/v1/trips/:tripId/bookings/preview ─────────────────────────────
// Parse-only without saving — used for the preview step in the modal

async function previewBooking(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId || req.user.id;
    const { text, imageBase64, mimeType } = req.body;

    const featureGate = await checkTripFeatureAccess(userId, tripId, 'AI Booking Import');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

    if (!text && !imageBase64) {
      return res.status(400).json({ error: 'Provide either text or imageBase64.' });
    }

    const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
    let result;

    if (imageBase64) {
      const imagePart = { inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } };
      result = await model.generateContent([PARSE_PROMPT, imagePart]);
    } else {
      result = await model.generateContent(`${PARSE_PROMPT}\n\nBooking text:\n${text}`);
    }

    let raw = result.response.text().trim();
    raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(raw);

    return res.json({ parsed });
  } catch (err) {
    logger.error('previewBooking error:', err.message);
    return res.status(500).json({ error: 'AI parsing failed. Please check the content and try again.' });
  }
}

module.exports = { importBooking, getBookings, updateBooking, deleteBooking, previewBooking };
