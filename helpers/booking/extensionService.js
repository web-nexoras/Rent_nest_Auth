const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { getOrInitProperty } = require("../property/propertyService");
const {
  isValidDateStr,
  diffNights,
  enumerateNights,
  getTodayInTimezone,
} = require("./dates");
const { calculateBookingPricing } = require("./pricing");
const {
  isDuplicateKeyError,
  matchesGuestContact,
  ensureBookingNightsPresent,
  notifyAdminRefundDue,
} = require("./bookingUtils");
const { verifyStatusToken } = require("./statusToken");
const bookingEmails = require("../email/bookingEmails");
const { invalidateCache } = require("../../middlewares/redisCache");

const EXTENDABLE_STATUSES = new Set(["confirmed", "checked_in"]);

const verifyGuestBookingAccess = (booking, req) => {
  if (!booking) return false;

  const token =
    req.query?.token ||
    req.body?.token ||
    req.headers?.["x-booking-token"] ||
    "";
  if (typeof token === "string" && token.trim() && verifyStatusToken(booking.code, token)) {
    return true;
  }

  const email = req.body?.email ?? req.query?.email;
  const phone = req.body?.phone ?? req.query?.phone;
  const contact = req.body?.contact ?? req.query?.contact;
  if (email || phone || contact) {
    return matchesGuestContact(booking, { email, phone, contact });
  }

  return false;
};

const computeAlreadyPaid = async (booking) => {
  const paidRows = await bookingPaymentSchema
    .find({ booking: booking._id, status: "paid" })
    .select("amount -_id")
    .lean();
  const sumPaid = paidRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const bookingTotalPaid =
    booking.paymentStatus === "paid" ? Number(booking.pricing?.total || 0) : 0;
  return Math.max(0, Math.round(Math.max(sumPaid, bookingTotalPaid)));
};

const validateAndComputeExtension = async ({ booking, newCheckOut, property: providedProp = null }) => {
  const property = providedProp || (await getOrInitProperty());

  if (!EXTENDABLE_STATUSES.has(booking.status)) {
    const err = new Error(
      `Only confirmed or checked-in bookings can be extended (current status: ${booking.status})`,
    );
    err.statusCode = 409;
    throw err;
  }

  const timezone = property?.timezone || "Asia/Dhaka";
  const today = getTodayInTimezone(timezone);
  if (today > booking.checkOut) {
    const err = new Error(
      `Cannot extend stay after check-out date (${booking.checkOut} in ${timezone})`,
    );
    err.statusCode = 409;
    throw err;
  }

  const cleanNewCheckOut = typeof newCheckOut === "string" ? newCheckOut.trim() : "";
  if (!isValidDateStr(cleanNewCheckOut)) {
    const err = new Error("newCheckOut must be a valid date in YYYY-MM-DD format");
    err.statusCode = 400;
    throw err;
  }

  if (cleanNewCheckOut <= booking.checkOut) {
    const err = new Error(
      `newCheckOut (${cleanNewCheckOut}) must be after current check-out (${booking.checkOut})`,
    );
    err.statusCode = 400;
    throw err;
  }

  const extraNights = diffNights(booking.checkOut, cleanNewCheckOut);
  const newNights = diffNights(booking.checkIn, cleanNewCheckOut);
  const maxNights = Number(property?.maxNights || 90);

  if (!Number.isInteger(extraNights) || extraNights < 1 || !Number.isInteger(newNights)) {
    const err = new Error("Invalid extension stay range");
    err.statusCode = 400;
    throw err;
  }

  if (newNights > maxNights) {
    const err = new Error(`Total stay cannot exceed maximum ${maxNights} night(s)`);
    err.statusCode = 400;
    throw err;
  }

  const [unit, category] = await Promise.all([
    unitSchema.findById(booking.unit).lean(),
    categorySchema.findById(booking.category).lean(),
  ]);

  if (!unit || !unit.isBookable || unit.assignedTenant) {
    const err = new Error("Assigned unit is no longer bookable");
    err.statusCode = 409;
    throw err;
  }

  if (!category) {
    const err = new Error("Booking category not found");
    err.statusCode = 404;
    throw err;
  }

  const recomputed = calculateBookingPricing({
    category,
    unit,
    property,
    nights: newNights,
  });

  const alreadyPaid = await computeAlreadyPaid(booking);
  const newTotal = Math.max(Number(recomputed.total || 0), alreadyPaid);
  const amountDue = Math.max(0, newTotal - alreadyPaid);

  const pricingForBooking = {
    ...recomputed,
    total: newTotal,
  };

  return {
    property,
    unit,
    category,
    fromDate: booking.checkOut,
    toDate: cleanNewCheckOut,
    extraNights,
    newNights,
    alreadyPaid,
    newTotal,
    amountDue,
    pricing: pricingForBooking,
    breakdown: recomputed,
  };
};

const acquireExtensionNights = async ({
  booking,
  unit,
  fromDate,
  toDate,
  extensionId,
}) => {
  const extraDates = enumerateNights(fromDate, toDate);
  if (extraDates.length === 0) {
    return { ok: false, reason: "No extension dates to acquire" };
  }

  const nightDocs = extraDates.map((date) => ({
    property: booking.property,
    unit: booking.unit,
    unitNumber: unit?.unitNumber || booking.unitNumber || "",
    date,
    booking: booking._id,
    extensionId,
    kind: "booking",
  }));

  try {
    await unitNightSchema.insertMany(nightDocs, { ordered: false });
    return { ok: true, dates: extraDates };
  } catch (err) {
    const insertedIds = err?.insertedDocs?.map((d) => d._id) || [];
    if (insertedIds.length > 0) {
      await unitNightSchema.deleteMany({
        _id: { $in: insertedIds },
        booking: booking._id,
        extensionId,
      });
    }
    if (!isDuplicateKeyError(err)) throw err;
    return { ok: false, conflict: true, dates: extraDates };
  }
};

/**
 * Atomically transitions an extension (pending_payment -> confirmed, or expired -> confirmed
 * when re-acquired) and updates checkOut, nights, pricing, and statusHistory.
 */
const confirmBookingExtension = async ({
  bookingId,
  extensionId,
  payment = null,
  actor = "system",
  note = "",
  allowFromExpired = false,
}) => {
  const booking = await bookingSchema.findById(bookingId);
  if (!booking) {
    return { ok: false, statusCode: 404, reason: "Booking not found" };
  }

  const ext = booking.extensions.id(extensionId);
  if (!ext) {
    return { ok: false, statusCode: 404, reason: "Booking extension not found" };
  }

  if (ext.status === "confirmed") {
    return {
      ok: true,
      alreadyProcessed: true,
      outcome: booking.paymentStatus === "refund_due" || ext.refundDue ? "refund_due" : "confirmed",
      booking,
      extension: ext,
    };
  }

  const now = new Date();
  const [property, unit, category] = await Promise.all([
    getOrInitProperty(),
    unitSchema.findById(booking.unit).lean(),
    categorySchema.findById(booking.category).lean(),
  ]);

  if (!EXTENDABLE_STATUSES.has(booking.status)) {
    const err = new Error(`Booking cannot be extended in '${booking.status}' status`);
    err.statusCode = 409;
    throw err;
  }

  // If expired and late payment arrived, try re-acquiring ONLY this extension's extra nights
  if (ext.status === "expired") {
    if (!allowFromExpired) {
      return { ok: false, statusCode: 409, reason: "Extension hold has expired", booking, extension: ext };
    }

    const extraDates = enumerateNights(ext.fromDate, ext.toDate);
    const existingRows = await unitNightSchema
      .find({ booking: booking._id, date: { $in: extraDates } })
      .select("date -_id")
      .lean();
    const existingSet = new Set(existingRows.map((r) => r.date));
    const missingDates = extraDates.filter((d) => !existingSet.has(d));

    let reacquired = missingDates.length === 0;
    if (!reacquired && unit && unit.isBookable && !unit.assignedTenant) {
      const docs = missingDates.map((date) => ({
        property: booking.property,
        unit: booking.unit,
        unitNumber: unit.unitNumber || booking.unitNumber || "",
        date,
        booking: booking._id,
        extensionId: ext._id,
        kind: "booking",
      }));
      try {
        await unitNightSchema.insertMany(docs, { ordered: false });
        reacquired = true;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        const insertedIds = err?.insertedDocs?.map((d) => d._id) || [];
        if (insertedIds.length > 0) {
          await unitNightSchema.deleteMany({
            _id: { $in: insertedIds },
            booking: booking._id,
            extensionId: ext._id,
          });
        }
        reacquired = false;
      }
    }

    if (!reacquired) {
      const marked = await bookingSchema.findOneAndUpdate(
        {
          _id: booking._id,
          extensions: { $elemMatch: { _id: ext._id, status: "expired" } },
        },
        {
          $set: {
            paymentStatus: "refund_due",
            "extensions.$.refundDue": true,
            ...(payment?._id ? { "extensions.$.paymentId": payment._id } : {}),
          },
          $push: {
            statusHistory: {
              status: booking.status,
              note: `Late payment (${payment?.tranId || "payment"}) arrived after extension expired, but nights were taken. Refund due.`,
              actor,
              at: now,
            },
          },
        },
        { returnDocument: "after" },
      );

      if (payment?._id) {
        await bookingPaymentSchema.updateOne({ _id: payment._id }, { $set: { status: "refund_due" } });
      }

      if (marked) {
        notifyAdminRefundDue({
          booking: marked,
          tranId: payment?.tranId,
          amount: ext.amountDue,
          reason: `Payment (${payment?.tranId || "N/A"}) arrived after extension ${ext._id} on ${marked.code} expired and the dates were no longer free.`,
        });
      }

      await invalidateCache("admin", "units", "payments", "public");
      const current = marked || (await bookingSchema.findById(booking._id));
      return {
        ok: true,
        alreadyProcessed: !marked,
        outcome: "refund_due",
        booking: current,
        extension: current?.extensions?.id(ext._id) || ext,
      };
    }
  }

  const newNights = diffNights(booking.checkIn, ext.toDate);
  const recomputed = category
    ? calculateBookingPricing({ category, unit, property, nights: newNights })
    : { ...booking.pricing.toObject?.() || booking.pricing, nights: newNights, total: ext.newTotal };
  // Always honor the quoted extension total (ext.newTotal) so post-quote category price edits cannot inflate invoice totals or credit unpaid money
  const newPricing = {
    ...recomputed,
    total: Number(ext.newTotal || 0),
  };

  const oldCheckOut = booking.checkOut;
  const oldNights = booking.nights;
  const oldTotal = booking.pricing?.total || 0;
  const currency = property?.currency || booking.pricing?.currency || "BDT";
  const allowedSourceStatuses = allowFromExpired
    ? ["pending_payment", "expired"]
    : ["pending_payment"];

  const confirmedBooking = await bookingSchema.findOneAndUpdate(
    {
      _id: booking._id,
      status: { $in: ["confirmed", "checked_in"] },
      extensions: {
        $elemMatch: {
          _id: ext._id,
          status: { $in: allowedSourceStatuses },
        },
      },
    },
    {
      $set: {
        checkOut: ext.toDate,
        nights: newNights,
        rateType: newPricing.rateType,
        pricing: newPricing,
        "extensions.$.status": "confirmed",
        "extensions.$.confirmedAt": now,
        "extensions.$.refundDue": false,
        ...(payment?._id ? { "extensions.$.paymentId": payment._id } : {}),
        ...(payment?.method ? { "extensions.$.paymentMethod": payment.method } : {}),
      },
      $push: {
        statusHistory: {
          status: booking.status,
          note: `Stay extended from ${oldCheckOut} (${oldNights}n, ${oldTotal} ${currency}) to ${ext.toDate} (${newNights}n, ${newPricing.total} ${currency})${note ? ` · ${note}` : ""}`,
          actor,
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (!confirmedBooking) {
    const reloaded = await bookingSchema.findById(booking._id);
    const reloadedExt = reloaded?.extensions?.id(ext._id);
    return {
      ok: true,
      alreadyProcessed: reloadedExt?.status === "confirmed",
      outcome: reloaded?.paymentStatus === "refund_due" || reloadedExt?.refundDue ? "refund_due" : "confirmed",
      booking: reloaded || booking,
      extension: reloadedExt || ext,
    };
  }

  const nightCheck = await ensureBookingNightsPresent({
    booking: confirmedBooking,
    paymentId: payment?._id || null,
    tranId: payment?.tranId || null,
  });

  if (!nightCheck.ok) {
    await bookingSchema.updateOne(
      { _id: confirmedBooking._id, "extensions._id": ext._id },
      { $set: { "extensions.$.refundDue": true } },
    );
  }

  await invalidateCache("admin", "units", "payments", "public");
  const finalBooking = await bookingSchema.findById(confirmedBooking._id);
  const finalExt = finalBooking?.extensions?.id(ext._id) || ext;
  const outcome = nightCheck.ok ? "confirmed" : "refund_due";

  if (outcome === "confirmed") {
    bookingEmails
      .sendBookingExtensionConfirmedEmail({
        booking: finalBooking,
        extension: finalExt,
        unit,
        payment,
        property,
      })
      .catch(() => {});
  }

  return {
    ok: true,
    alreadyProcessed: false,
    outcome,
    booking: finalBooking,
    extension: finalExt,
  };
};

module.exports = {
  EXTENDABLE_STATUSES,
  verifyGuestBookingAccess,
  computeAlreadyPaid,
  validateAndComputeExtension,
  acquireExtensionNights,
  confirmBookingExtension,
};
