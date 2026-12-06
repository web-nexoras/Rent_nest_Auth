const crypto = require("node:crypto");
const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  findBookingByIdOrCode,
  ensureBookingNightsPresent,
} = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const bookingEmails = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/mark-paid
const markBookingPaid = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const now = new Date();
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
  const extraSet = {
    ...(existing.approvedAt ? {} : { approvedAt: now }),
    ...(req.body?.adminNotes !== undefined ? { adminNotes: String(req.body.adminNotes).trim() } : {}),
  };

  const booking = await bookingSchema.findOneAndUpdate(
    { _id: existing._id, status: { $in: ["pending", "approved"] } },
    {
      $set: {
        status: "confirmed",
        paymentStatus: "paid",
        confirmedAt: now,
        expiresAt: null,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "confirmed",
          note: note || "Marked as paid by admin",
          actor: req.user?.email || "admin",
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (!booking) {
    const current = await bookingSchema.findById(existing._id).select("status").lean();
    return res.status(409).json({
      success: false,
      message: `Cannot mark booking as paid in '${current?.status || existing.status}' status`,
    });
  }

  const method =
    typeof req.body?.method === "string" && req.body.method.trim()
      ? req.body.method.trim()
      : "Cash";
  const paymentDoc = await bookingPaymentSchema.create({
    property: booking.property,
    booking: booking._id,
    tranId: `RNB-MANUAL-${booking.code}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    amount: booking.pricing.total,
    currency: booking.pricing.currency || "BDT",
    method,
    status: "paid",
    paidAt: now,
  });

  const nightCheck = await ensureBookingNightsPresent({
    booking,
    paymentId: paymentDoc._id,
    tranId: paymentDoc.tranId,
  });
  await invalidateCache("admin", "units", "public");

  const finalBooking = nightCheck.booking;
  if (nightCheck.ok) {
    const [unitDoc, catDoc, propDoc] = await Promise.all([
      unitSchema.findById(finalBooking.unit).select("unitNumber floor").lean(),
      categorySchema.findById(finalBooking.category).select("name").lean(),
      getOrInitProperty(),
    ]);
    bookingEmails
      .sendBookingPaymentReceiptEmail({
        booking: finalBooking,
        unit: unitDoc,
        category: catDoc,
        payment: paymentDoc,
        property: propDoc,
      })
      .catch(() => {});
  }

  return res.status(200).json({
    success: true,
    message: nightCheck.ok
      ? "Booking marked as paid and confirmed"
      : "Booking payment recorded, but unit nights conflicted; marked refund_due",
    booking: finalBooking,
  });
});

module.exports = { markBookingPaid };
