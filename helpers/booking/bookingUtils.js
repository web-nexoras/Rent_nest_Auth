const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { getOrInitProperty } = require("../property/propertyService");
const { enumerateNights } = require("./dates");
const mailService = require("../email/mailService");

const isDuplicateKeyError = (err) => {
  if (!err) return false;
  if (err.code === 11000) return true;
  if (Array.isArray(err.writeErrors) && err.writeErrors.some((w) => w.code === 11000)) return true;
  if (err.name === "MongoBulkWriteError" && err.code === 11000) return true;
  return false;
};

const normalizeDigits = (val = "") => String(val).replace(/\D/g, "");

const matchesGuestContact = (booking, { email, phone, contact }) => {
  const candidateEmail = (email || (contact && String(contact).includes("@") ? contact : "") || "")
    .trim()
    .toLowerCase();
  const candidatePhone = (phone || (contact && !String(contact).includes("@") ? contact : "") || "").trim();

  if (candidateEmail && booking.guest?.email?.toLowerCase() === candidateEmail) {
    return true;
  }

  if (candidatePhone) {
    if (booking.guest?.phone?.trim() === candidatePhone) return true;
    const storedDigits = normalizeDigits(booking.guest?.phone);
    const inputDigits = normalizeDigits(candidatePhone);
    if (storedDigits.length >= 6 && inputDigits.length >= 6) {
      if (storedDigits === inputDigits) return true;
      if (storedDigits.slice(-10) === inputDigits.slice(-10)) return true;
    }
  }

  return false;
};

const buildBookingSnapshotFields = ({ unit, category } = {}) => ({
  unitNumber: unit?.unitNumber || "",
  floor: unit?.floor || "",
  categoryName: category?.name || "",
  categorySlug: category?.slug ? String(category.slug).toLowerCase() : "",
});

const sanitizeExtensionForGuest = (ext) => ({
  _id: ext._id,
  fromDate: ext.fromDate,
  toDate: ext.toDate,
  nights: ext.nights,
  amountDue: ext.amountDue,
  newTotal: ext.newTotal,
  rateType: ext.rateType,
  status: ext.status,
  expiresAt: ext.expiresAt || null,
  createdBy: ext.createdBy || "guest",
  paymentMethod: ext.paymentMethod || undefined,
  refundDue: Boolean(ext.refundDue),
  confirmedAt: ext.confirmedAt || null,
  createdAt: ext.createdAt || null,
});

const sanitizeBookingForGuest = (booking) => ({
  _id: booking._id,
  code: booking.code,
  status: booking.status,
  paymentStatus: booking.paymentStatus,
  checkIn: booking.checkIn,
  checkOut: booking.checkOut,
  nights: booking.nights,
  adults: booking.adults,
  children: booking.children,
  rateType: booking.rateType,
  pricing: booking.pricing,
  expiresAt: booking.expiresAt,
  approvedAt: booking.approvedAt,
  confirmedAt: booking.confirmedAt,
  checkedInAt: booking.checkedInAt,
  completedAt: booking.completedAt,
  rejectedAt: booking.rejectedAt,
  cancelledAt: booking.cancelledAt,
  expiredAt: booking.expiredAt,
  rejectReason: booking.rejectReason || undefined,
  cancelReason: booking.cancelReason || undefined,
  guest: booking.guest,
  unit: booking.unit,
  unitNumber: booking.unitNumber || booking.unit?.unitNumber || "",
  floor: booking.floor || booking.unit?.floor || "",
  category: booking.category,
  categoryName: booking.categoryName || booking.category?.name || "",
  categorySlug: booking.categorySlug || booking.category?.slug || "",
  extensions: Array.isArray(booking.extensions)
    ? booking.extensions.map(sanitizeExtensionForGuest)
    : [],
  createdAt: booking.createdAt,
});

const findBookingByIdOrCode = async (idOrCode) => {
  const clean = String(idOrCode || "").trim();
  if (mongoose.isValidObjectId(clean)) {
    return bookingSchema.findById(clean);
  }
  return bookingSchema.findOne({ code: clean.toUpperCase() });
};

const buildInvoicePayload = async (booking) => {
  const [property, payments] = await Promise.all([
    getOrInitProperty(),
    bookingPaymentSchema
      .find({ booking: booking._id })
      .select("tranId amount currency method status paidAt gateway.valId gateway.cardType createdAt")
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  const extensions = Array.isArray(booking.extensions)
    ? booking.extensions.map(sanitizeExtensionForGuest)
    : [];
  const confirmedExtensionsTotal = extensions
    .filter((ext) => ext.status === "confirmed")
    .reduce((sum, ext) => sum + Number(ext.amountDue || 0), 0);
  const currentTotal = Number(booking.pricing?.total || 0);
  const originalTotal = Math.max(0, currentTotal - confirmedExtensionsTotal);

  return {
    invoiceNumber: `INV-${booking.code}`,
    issuedAt: booking.confirmedAt || booking.createdAt,
    property: {
      name: property.name,
      currency: property.currency,
      timezone: property.timezone,
      checkInTime: property.checkInTime,
      checkOutTime: property.checkOutTime,
      contact: property.contact,
    },
    booking: {
      _id: booking._id,
      code: booking.code,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: booking.nights,
      adults: booking.adults,
      children: booking.children,
      rateType: booking.rateType,
      unitNumber: booking.unitNumber || booking.unit?.unitNumber || "",
      floor: booking.floor || booking.unit?.floor || "",
      categoryName: booking.categoryName || booking.category?.name || "",
      categorySlug: booking.categorySlug || booking.category?.slug || "",
      confirmedAt: booking.confirmedAt,
      createdAt: booking.createdAt,
    },
    guest: booking.guest,
    unit: booking.unit,
    category: booking.category,
    pricing: booking.pricing,
    extensions,
    totals: {
      originalTotal,
      extensionsTotal: confirmedExtensionsTotal,
      grandTotal: originalTotal + confirmedExtensionsTotal,
    },
    payments,
  };
};

const notifyAdminRefundDue = ({ booking, tranId, amount, reason }) => {
  if (!(process.env.NOTIFY_EMAIL || process.env.SMTP_USER || process.env.EMAIL_USER)) {
    return;
  }
  mailService
    .sendNoticeEmail({
      subject: `Refund Required: Booking ${booking.code}`,
      title: "Refund Required for Booking Conflict",
      message:
        reason ||
        `Payment (${tranId || "confirmed"}) requires refund on booking ${booking.code} because UnitNight inventory could not be secured.`,
      details: {
        "Booking Code": booking.code,
        Guest: `${booking.guest?.name || ""} (${booking.guest?.email || ""})`,
        Dates: `${booking.checkIn} to ${booking.checkOut}`,
        Amount: `${amount ?? booking.pricing?.total ?? 0} ${booking.pricing?.currency || "BDT"}`,
        "Transaction ID": tranId || "N/A",
      },
    })
    .catch(() => {});
};

/**
 * Verifies UnitNight.countDocuments({ booking }) === booking.nights after confirmation.
 * Inserts missing nights if needed; on conflict marks booking/payment refund_due and notifies admin.
 */
const ensureBookingNightsPresent = async ({ booking, paymentId = null, tranId = null }) => {
  const existingNights = await unitNightSchema
    .find({ booking: booking._id })
    .select("date -_id")
    .lean();

  if (existingNights.length === booking.nights) {
    return { ok: true, repaired: false, booking };
  }

  const expectedDates = enumerateNights(booking.checkIn, booking.checkOut);
  const existingSet = new Set(existingNights.map((n) => n.date));
  const missingDates = expectedDates.filter((d) => !existingSet.has(d));

  const unit = await unitSchema.findById(booking.unit).lean();
  let conflict = !unit || !unit.isBookable || Boolean(unit.assignedTenant) || expectedDates.length !== booking.nights;

  if (!conflict && missingDates.length > 0) {
    const unitNumber = unit?.unitNumber || booking.unitNumber || "";
    const missingDocs = missingDates.map((date) => ({
      property: booking.property,
      unit: booking.unit,
      unitNumber,
      date,
      booking: booking._id,
      kind: "booking",
    }));

    try {
      await unitNightSchema.insertMany(missingDocs, { ordered: false });
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      const insertedIds = err.insertedDocs?.map((d) => d._id) || [];
      const currentCount = await unitNightSchema.countDocuments({ booking: booking._id });
      if (currentCount !== booking.nights) {
        if (insertedIds.length > 0) {
          await unitNightSchema.deleteMany({ _id: { $in: insertedIds }, booking: booking._id });
        }
        conflict = true;
      }
    }
  }

  if (!conflict) {
    const finalCount = await unitNightSchema.countDocuments({ booking: booking._id });
    if (finalCount === booking.nights) {
      return { ok: true, repaired: true, booking };
    }
  }

  const now = new Date();
  const updatedBooking = await bookingSchema.findOneAndUpdate(
    { _id: booking._id },
    {
      $set: { paymentStatus: "refund_due" },
      $push: {
        statusHistory: {
          status: booking.status,
          note: "UnitNight conflict detected after confirmation; marked refund_due",
          actor: "system",
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (paymentId) {
    await bookingPaymentSchema.updateOne(
      { _id: paymentId },
      { $set: { status: "refund_due" } },
    );
  }

  notifyAdminRefundDue({
    booking: updatedBooking || booking,
    tranId,
    amount: booking.pricing?.total,
    reason: `Confirmed booking ${booking.code} could not secure all ${booking.nights} UnitNight rows due to a concurrent conflict. Marked refund_due.`,
  });

  return { ok: false, booking: updatedBooking || booking };
};

/**
 * Atomically cancels a booking in [pending, approved, confirmed] using conditional findOneAndUpdate.
 * Returns { booking, wasPaid } or { booking: null, currentStatus }.
 */
const atomicCancelBooking = async ({
  bookingId,
  reason = "",
  actor = "admin",
  adminNotes = undefined,
}) => {
  const now = new Date();
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  const extraSet = adminNotes !== undefined ? { adminNotes: String(adminNotes).trim() } : {};
  const historyNote = cleanReason ? `Cancelled by ${actor}: ${cleanReason}` : `Cancelled by ${actor}`;

  // Try confirmed/paid transition first -> sets paymentStatus: "refund_due"
  const paidCancelled = await bookingSchema.findOneAndUpdate(
    {
      _id: bookingId,
      status: { $in: ["pending", "approved", "confirmed"] },
      $or: [{ status: "confirmed" }, { paymentStatus: "paid" }],
    },
    {
      $set: {
        status: "cancelled",
        paymentStatus: "refund_due",
        cancelledAt: now,
        cancelReason: cleanReason,
        expiresAt: null,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "cancelled",
          note: historyNote,
          actor,
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (paidCancelled) {
    await cancelPendingBookingExtensions({ bookingId, actor, reason: cleanReason || "Booking cancelled" }).catch(() => {});
    return { booking: paidCancelled, wasPaid: true };
  }

  // Otherwise try pending/approved unpaid transition
  const unpaidCancelled = await bookingSchema.findOneAndUpdate(
    {
      _id: bookingId,
      status: { $in: ["pending", "approved"] },
      paymentStatus: { $ne: "paid" },
    },
    {
      $set: {
        status: "cancelled",
        cancelledAt: now,
        cancelReason: cleanReason,
        expiresAt: null,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "cancelled",
          note: historyNote,
          actor,
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (unpaidCancelled) {
    await cancelPendingBookingExtensions({ bookingId, actor, note: cleanReason || "Booking cancelled" }).catch(() => {});
    return { booking: unpaidCancelled, wasPaid: false };
  }

  // Retry paid transition once in case booking was confirmed concurrently right before unpaid attempt
  const retryPaid = await bookingSchema.findOneAndUpdate(
    {
      _id: bookingId,
      status: { $in: ["pending", "approved", "confirmed"] },
      $or: [{ status: "confirmed" }, { paymentStatus: "paid" }],
    },
    {
      $set: {
        status: "cancelled",
        paymentStatus: "refund_due",
        cancelledAt: now,
        cancelReason: cleanReason,
        expiresAt: null,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "cancelled",
          note: historyNote,
          actor,
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (retryPaid) {
    await cancelPendingBookingExtensions({ bookingId, actor, note: cleanReason || "Booking cancelled" }).catch(() => {});
    return { booking: retryPaid, wasPaid: true };
  }

  const current = await bookingSchema.findById(bookingId).select("status").lean();
  return { booking: null, wasPaid: false, currentStatus: current?.status };
};

/**
 * Cancels any pending_payment extensions on a booking and releases ONLY their UnitNight rows.
 */
const cancelPendingBookingExtensions = async ({
  bookingId,
  actor = "system",
  note = "Main booking status changed",
} = {}) => {
  const doc = await bookingSchema.findById(bookingId).select("extensions").lean();
  const pendingExtIds = (doc?.extensions || [])
    .filter((ext) => ext.status === "pending_payment")
    .map((ext) => ext._id);

  if (pendingExtIds.length === 0) return 0;

  const now = new Date();
  await bookingSchema.updateOne(
    { _id: bookingId },
    {
      $set: {
        "extensions.$[ext].status": "cancelled",
        "extensions.$[ext].cancelledAt": now,
      },
    },
    { arrayFilters: [{ "ext.status": "pending_payment" }] },
  );

  await unitNightSchema.deleteMany({
    booking: bookingId,
    extensionId: { $in: pendingExtIds },
    kind: "booking",
  });

  if (note) {
    await bookingSchema.updateOne(
      { _id: bookingId },
      {
        $push: {
          statusHistory: {
            status: "cancelled",
            note: `Pending stay extension(s) cancelled: ${note}`,
            actor,
            at: now,
          },
        },
      },
    );
  }

  return pendingExtIds.length;
};

module.exports = {
  isDuplicateKeyError,
  matchesGuestContact,
  buildBookingSnapshotFields,
  sanitizeExtensionForGuest,
  sanitizeBookingForGuest,
  findBookingByIdOrCode,
  buildInvoicePayload,
  notifyAdminRefundDue,
  ensureBookingNightsPresent,
  atomicCancelBooking,
  cancelPendingBookingExtensions,
};
