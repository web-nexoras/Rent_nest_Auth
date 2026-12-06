const mongoose = require("mongoose");
const crypto = require("node:crypto");
const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { validateStayDates, enumerateNights } = require("../../helpers/booking/dates");
const { calculateBookingPricing } = require("../../helpers/booking/pricing");
const { generateBookingCode } = require("../../helpers/booking/bookingCode");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  isDuplicateKeyError,
  buildBookingSnapshotFields,
} = require("../../helpers/booking/bookingUtils");
const { parseNumber } = require("../../helpers/numbers");
const { invalidateCache } = require("../../middlewares/redisCache");
const {
  sendBookingApprovedEmail,
  sendBookingPaymentReceiptEmail,
} = require("../../helpers/email/bookingEmails");

// POST /api/v1/admin/bookings (manual booking)
const createAdminBooking = asyncHandler(async (req, res) => {
  const {
    unitId,
    checkIn,
    checkOut,
    adults = 1,
    children = 0,
    guest = {},
    markPaid = false,
    adminNotes = "",
  } = req.body || {};

  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({ success: false, message: "Valid unitId is required" });
  }

  if (!guest || typeof guest !== "object" || Array.isArray(guest)) {
    return res.status(400).json({ success: false, message: "Guest details object is required" });
  }

  const guestName = typeof guest.name === "string" ? guest.name.trim() : "";
  const guestEmail = typeof guest.email === "string" ? guest.email.trim().toLowerCase() : "";
  const guestPhone = typeof guest.phone === "string" ? guest.phone.trim() : "";
  const guestCountry =
    typeof guest.country === "string" && guest.country.trim()
      ? guest.country.trim()
      : "Bangladesh";

  if (!guestName || !guestEmail || !guestPhone) {
    return res.status(400).json({
      success: false,
      message: "guest.name, guest.email, and guest.phone are required",
    });
  }

  const parsedAdults = parseNumber(adults, "adults", { required: true, min: 1, integer: true });
  const parsedChildren = parseNumber(children, "children", { min: 0, integer: true });
  if (parsedAdults.error) return res.status(400).json({ success: false, message: parsedAdults.error });
  if (parsedChildren.error) return res.status(400).json({ success: false, message: parsedChildren.error });
  const totalGuests = parsedAdults.value + (parsedChildren.value || 0);

  const property = await getOrInitProperty();
  const dateCheck = validateStayDates({ checkIn, checkOut, property });
  if (dateCheck.error) {
    return res.status(400).json({ success: false, message: dateCheck.error });
  }

  const unit = await unitSchema.findById(unitId).lean();
  if (!unit) {
    return res.status(404).json({ success: false, message: "Unit not found" });
  }
  if (!unit.isBookable) {
    return res.status(409).json({
      success: false,
      message: "Unit is disabled and not bookable",
    });
  }

  const category = unit.category
    ? await categorySchema.findOne({ _id: unit.category }).lean()
    : null;
  if (!category) {
    return res.status(400).json({ success: false, message: "Unit has no assigned category" });
  }
  const categoryDateCheck = validateStayDates({ checkIn, checkOut, property, category });
  if (categoryDateCheck.error) {
    return res.status(400).json({ success: false, message: categoryDateCheck.error });
  }
  if (totalGuests > category.maxGuests) {
    return res.status(400).json({
      success: false,
      message: `Maximum ${category.maxGuests} guest(s) allowed for ${category.name}`,
    });
  }

  await expireStaleBookings();

  const pricing = calculateBookingPricing({
    category,
    unit,
    property,
    nights: dateCheck.nights,
  });

  const now = new Date();
  const isAlreadyPaid = Boolean(markPaid);

  let initialStatus = "approved";
  let initialPaymentStatus = "unpaid";
  let expiresAt = null;
  let confirmedAt = null;
  let historyNote = "Manual booking created by admin";

  if (isAlreadyPaid) {
    initialStatus = "confirmed";
    initialPaymentStatus = "paid";
    confirmedAt = now;
    historyNote = "Manual booking created and marked paid by admin";
  } else {
    const rawHoldMinutes = Number(property.paymentHoldMinutes || 30);
    const paymentHoldMinutes = Math.min(1440, Math.max(5, rawHoldMinutes));
    expiresAt = new Date(now.getTime() + paymentHoldMinutes * 60 * 1000);
  }

  const snapshots = buildBookingSnapshotFields({ unit, category });

  const booking = await bookingSchema.create({
    property: unit.property || property._id,
    code: generateBookingCode(),
    unit: unit._id,
    category: category._id,
    ...snapshots,
    guest: {
      name: guestName,
      email: guestEmail,
      phone: guestPhone,
      country: guestCountry,
    },
    adults: parsedAdults.value,
    children: parsedChildren.value || 0,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    nights: dateCheck.nights,
    rateType: pricing.rateType,
    pricing,
    status: initialStatus,
    paymentStatus: initialPaymentStatus,
    expiresAt,
    approvedAt: now,
    confirmedAt,
    adminNotes: String(adminNotes || "").trim(),
    source: "admin_manual",
    statusHistory: [
      {
        status: initialStatus,
        note: historyNote,
        actor: req.user?.email || "admin",
        at: now,
      },
    ],
  });

  const nightsList = enumerateNights(dateCheck.checkIn, dateCheck.checkOut);
  const nightDocs = nightsList.map((date) => ({
    property: unit.property || property._id,
    unit: unit._id,
    unitNumber: unit.unitNumber || "",
    date,
    booking: booking._id,
    kind: "booking",
  }));

  try {
    await unitNightSchema.insertMany(nightDocs, { ordered: false });
  } catch (err) {
    await unitNightSchema.deleteMany({ booking: booking._id });
    await bookingSchema.deleteOne({ _id: booking._id });

    if (isDuplicateKeyError(err)) {
      const conflicts = await unitNightSchema
        .find({ unit: unit._id, date: { $in: nightsList } })
        .select("date -_id")
        .sort({ date: 1 })
        .lean();
      return res.status(409).json({
        success: false,
        message: "Selected dates conflict with existing bookings or maintenance blocks",
        occupiedDates: conflicts.map((c) => c.date),
      });
    }
    throw err;
  }

  let paymentDoc = null;
  if (isAlreadyPaid) {
    paymentDoc = await bookingPaymentSchema.create({
      property: booking.property,
      booking: booking._id,
      tranId: `RNB-MANUAL-${booking.code}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      amount: booking.pricing.total,
      currency: booking.pricing.currency || "BDT",
      method: "Cash",
      status: "paid",
      paidAt: now,
    });
  }

  await invalidateCache("admin", "units", "public");

  if (isAlreadyPaid) {
    sendBookingPaymentReceiptEmail({
      booking,
      unit,
      category,
      payment: paymentDoc,
    }).catch(() => {});
  } else {
    sendBookingApprovedEmail({
      booking,
      unit,
      category,
      property,
    }).catch(() => {});
  }

  return res.status(201).json({
    success: true,
    message: "Manual booking created successfully",
    booking,
  });
});

module.exports = { createAdminBooking };
