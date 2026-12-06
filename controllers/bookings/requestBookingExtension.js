const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  verifyGuestBookingAccess,
  validateAndComputeExtension,
  acquireExtensionNights,
  confirmBookingExtension,
} = require("../../helpers/booking/extensionService");
const { sanitizeBookingForGuest, sanitizeExtensionForGuest } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// POST /api/v1/public/bookings/:code/extend
const requestBookingExtension = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const code = String(req.params.code || "").trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ success: false, message: "Booking code is required" });
  }

  await expireStaleBookings();

  const booking = await bookingSchema.findOne({ code });
  if (!booking || !verifyGuestBookingAccess(booking, req)) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const calc = await validateAndComputeExtension({
    booking,
    newCheckOut: req.body?.newCheckOut,
  });

  const holdMinutes = Math.max(5, Number(calc.property?.paymentHoldMinutes ?? 30));
  const now = new Date();
  const expiresAt = calc.amountDue > 0 ? new Date(now.getTime() + holdMinutes * 60 * 1000) : null;
  const extensionId = new mongoose.Types.ObjectId();

  const extensionDoc = {
    _id: extensionId,
    fromDate: calc.fromDate,
    toDate: calc.toDate,
    nights: calc.extraNights,
    amountDue: calc.amountDue,
    newTotal: calc.newTotal,
    rateType: calc.pricing.rateType,
    status: "pending_payment",
    expiresAt,
    createdBy: "guest",
    createdAt: now,
  };

  // Acquire extra nights first via UnitNight unique index
  const nightAcquire = await acquireExtensionNights({
    booking,
    unit: calc.unit,
    fromDate: calc.fromDate,
    toDate: calc.toDate,
    extensionId,
  });

  if (!nightAcquire.ok) {
    return res.status(409).json({
      success: false,
      message: "Selected extension dates are no longer available for this unit",
      conflictDates: nightAcquire.dates,
    });
  }

  const pushed = await bookingSchema.findOneAndUpdate(
    {
      _id: booking._id,
      status: { $in: ["confirmed", "checked_in"] },
      checkOut: calc.fromDate,
    },
    {
      $push: {
        extensions: extensionDoc,
      },
    },
    { returnDocument: "after" },
  );

  if (!pushed) {
    await require("../../models/unitNightSchema").deleteMany({
      booking: booking._id,
      extensionId,
      kind: "booking",
    });
    return res.status(409).json({
      success: false,
      message: "Booking changed before extension could be held; please try again",
    });
  }

  if (calc.amountDue === 0) {
    const confirmed = await confirmBookingExtension({
      bookingId: booking._id,
      extensionId,
      actor: "guest",
      note: "Zero additional balance due",
    });
    return res.status(200).json({
      success: true,
      message: "Stay extension confirmed with zero additional amount due",
      extensionId: String(extensionId),
      amountDue: 0,
      newTotal: calc.newTotal,
      alreadyPaid: calc.alreadyPaid,
      extension: sanitizeExtensionForGuest(confirmed.extension),
      booking: sanitizeBookingForGuest(confirmed.booking.toObject()),
    });
  }

  await invalidateCache("admin", "units", "public");
  const savedExt = pushed.extensions.id(extensionId);

  bookingEmails
    .sendBookingExtensionRequestedEmail({
      booking: pushed,
      extension: savedExt,
      unit: calc.unit,
      property: calc.property,
    })
    .catch(() => {});

  return res.status(201).json({
    success: true,
    message: `Extension nights held for ${holdMinutes} minutes. Complete payment to confirm.`,
    extensionId: String(extensionId),
    amountDue: calc.amountDue,
    newTotal: calc.newTotal,
    alreadyPaid: calc.alreadyPaid,
    expiresAt,
    paymentHoldMinutes: holdMinutes,
    breakdown: calc.breakdown,
    extension: sanitizeExtensionForGuest(savedExt),
    booking: sanitizeBookingForGuest(pushed.toObject()),
  });
});

module.exports = { requestBookingExtension };
