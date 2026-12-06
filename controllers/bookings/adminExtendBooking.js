const crypto = require("node:crypto");
const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const {
  validateAndComputeExtension,
  acquireExtensionNights,
  confirmBookingExtension,
} = require("../../helpers/booking/extensionService");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// POST /api/v1/admin/bookings/:id/extend (and alias /bookings/:id/extend)
const adminExtendBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const calc = await validateAndComputeExtension({
    booking: existing,
    newCheckOut: req.body?.newCheckOut,
  });

  const now = new Date();
  const extensionId = new mongoose.Types.ObjectId();
  const markPaidInput = req.body?.markPaid;
  const shouldMarkPaid = Boolean(markPaidInput) || calc.amountDue === 0;
  const paidMethod =
    typeof markPaidInput?.method === "string" && markPaidInput.method.trim()
      ? markPaidInput.method.trim()
      : "Cash";
  const paidReference =
    typeof markPaidInput?.reference === "string" ? markPaidInput.reference.trim() : "";

  const holdMinutes = Math.max(5, Number(calc.property?.paymentHoldMinutes ?? 30));
  const expiresAt = shouldMarkPaid ? null : new Date(now.getTime() + holdMinutes * 60 * 1000);

  const nightAcquire = await acquireExtensionNights({
    booking: existing,
    unit: calc.unit,
    fromDate: calc.fromDate,
    toDate: calc.toDate,
    extensionId,
  });

  if (!nightAcquire.ok) {
    return res.status(409).json({
      success: false,
      message: "Selected extension dates are no longer available",
      conflictDates: nightAcquire.dates,
    });
  }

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
    createdBy: "admin",
    paymentMethod: shouldMarkPaid ? paidMethod : "",
    paymentReference: shouldMarkPaid ? paidReference : "",
    createdAt: now,
  };

  const pushed = await bookingSchema.findOneAndUpdate(
    {
      _id: existing._id,
      status: { $in: ["confirmed", "checked_in"] },
      checkOut: calc.fromDate,
    },
    { $push: { extensions: extensionDoc } },
    { returnDocument: "after" },
  );

  if (!pushed) {
    await unitNightSchema.deleteMany({
      booking: existing._id,
      extensionId,
      kind: "booking",
    });
    return res.status(409).json({
      success: false,
      message: "Booking state changed while holding extension nights",
    });
  }

  if (!shouldMarkPaid) {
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
      message: `Extension held for ${holdMinutes} minutes awaiting payment`,
      extensionId: String(extensionId),
      amountDue: calc.amountDue,
      newTotal: calc.newTotal,
      alreadyPaid: calc.alreadyPaid,
      expiresAt,
      extension: savedExt,
      booking: pushed,
    });
  }

  let paymentDoc = null;
  if (calc.amountDue > 0) {
    paymentDoc = await bookingPaymentSchema.create({
      property: existing.property,
      booking: existing._id,
      extensionId,
      tranId: `RNE-MANUAL-${existing.code}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      amount: calc.amountDue,
      currency: calc.pricing.currency || "BDT",
      method: paidMethod,
      status: "paid",
      paidAt: now,
    });
  }

  const confirmed = await confirmBookingExtension({
    bookingId: existing._id,
    extensionId,
    payment: paymentDoc,
    actor: req.user?.email || "admin",
    note: paidReference
      ? `Admin marked paid (${paidMethod}, ref: ${paidReference})`
      : `Admin marked paid (${paidMethod})`,
  });

  return res.status(200).json({
    success: true,
    message:
      confirmed.outcome === "confirmed"
        ? "Stay extended and confirmed"
        : "Extension payment recorded, but nights conflicted; marked refund_due",
    extensionId: String(extensionId),
    amountDue: calc.amountDue,
    newTotal: calc.newTotal,
    alreadyPaid: calc.alreadyPaid,
    extension: confirmed.extension,
    booking: confirmed.booking,
  });
});

module.exports = { adminExtendBooking };
