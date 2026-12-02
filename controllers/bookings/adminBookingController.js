const mongoose = require("mongoose");
const crypto = require("node:crypto");
const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const contactMessageSchema = require("../../models/contactMessageSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../property/propertyController");
const {
  validateStayDates,
  isValidDateStr,
  diffNights,
  enumerateNights,
  enumerateInclusiveDates,
  getTodayInTimezone,
  addDays,
} = require("../../helpers/booking/dates");
const { calculateBookingPricing } = require("../../helpers/booking/pricing");
const { generateBookingCode } = require("../../helpers/booking/bookingCode");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { parseNumber } = require("../../helpers/numbers");
const { parsePagination } = require("../../helpers/pagination");
const { invalidateCache } = require("../../middlewares/redisCache");
const { getBookingAnalytics } = require("../../helpers/booking/bookingStats");
const {
  sendBookingApprovedEmail,
  sendBookingRejectedEmail,
  sendBookingPaymentReceiptEmail,
  sendBookingCancelledOrExpiredEmail,
} = require("../../helpers/email/bookingEmails");

const isDuplicateKeyError = (err) => {
  if (!err) return false;
  if (err.code === 11000) return true;
  if (Array.isArray(err.writeErrors) && err.writeErrors.some((w) => w.code === 11000)) return true;
  if (err.name === "MongoBulkWriteError" && err.code === 11000) return true;
  return false;
};

const findBookingByIdOrCode = async (idOrCode) => {
  const clean = String(idOrCode || "").trim();
  if (mongoose.isValidObjectId(clean)) {
    return bookingSchema.findById(clean);
  }
  return bookingSchema.findOne({ code: clean.toUpperCase() });
};

// GET /api/v1/admin/bookings
const getAdminBookings = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const { status, paymentStatus, unitId, categoryId, search, from, to } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });

  const filter = {};
  if (status) filter.status = String(status).trim();
  if (paymentStatus) filter.paymentStatus = String(paymentStatus).trim();
  if (unitId && mongoose.isValidObjectId(unitId)) filter.unit = unitId;
  if (categoryId && mongoose.isValidObjectId(categoryId)) filter.category = categoryId;
  if (from && isValidDateStr(from)) filter.checkOut = { $gte: from };
  if (to && isValidDateStr(to)) filter.checkIn = { ...(filter.checkIn || {}), $lte: to };

  if (search && String(search).trim()) {
    const regex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [
      { code: regex },
      { "guest.name": regex },
      { "guest.email": regex },
      { "guest.phone": regex },
    ];
  }

  const [bookings, total] = await Promise.all([
    bookingSchema
      .find(filter)
      .populate("unit", "unitNumber floor floorLevel view")
      .populate("category", "name slug")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    bookingSchema.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit) || 1,
    bookings,
  });
});

// GET /api/v1/admin/bookings/:id
const getAdminBookingById = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const { id } = req.params;
  const query = mongoose.isValidObjectId(id)
    ? { _id: id }
    : { code: String(id || "").trim().toUpperCase() };

  const booking = await bookingSchema
    .findOne(query)
    .populate("unit", "unitNumber floor floorLevel view nightlyPremium images")
    .populate("category", "name slug nightlyRate monthlyRate maxGuests")
    .lean();

  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  return res.status(200).json({ success: true, booking });
});

// PATCH /api/v1/admin/bookings/:id/approve
const approveBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "pending") {
    return res.status(409).json({
      success: false,
      message: `Only pending bookings can be approved (current status: ${booking.status})`,
    });
  }

  const property = await getOrInitProperty();
  const now = new Date();
  const holdHours = Number(property.approvedHoldHours || 12);

  booking.status = "approved";
  booking.approvedAt = now;
  booking.expiresAt = new Date(now.getTime() + holdHours * 60 * 60 * 1000);
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "approved",
    note: "Approved by admin; awaiting guest payment",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await invalidateCache("admin", "units", "public");

  const [unitDoc, catDoc] = await Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
  ]);
  sendBookingApprovedEmail({ booking, unit: unitDoc, category: catDoc, property }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking approved successfully",
    booking,
  });
});

// PATCH /api/v1/admin/bookings/:id/reject
const rejectBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot reject booking in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

  booking.status = "rejected";
  booking.rejectedAt = now;
  booking.rejectReason = reason;
  booking.expiresAt = null;
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "rejected",
    note: reason ? `Rejected by admin: ${reason}` : "Rejected by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await unitNightSchema.deleteMany({ booking: booking._id });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  sendBookingRejectedEmail({ booking, unit: unitDoc, reason }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking rejected and held nights released",
    booking,
  });
});

// PATCH /api/v1/admin/bookings/:id/cancel
const adminCancelBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved", "confirmed"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot cancel booking in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const wasPaid = booking.status === "confirmed" || booking.paymentStatus === "paid";

  booking.status = "cancelled";
  booking.cancelledAt = now;
  booking.cancelReason = reason;
  booking.expiresAt = null;
  if (wasPaid) {
    booking.paymentStatus = "refund_due";
  }
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "cancelled",
    note: reason ? `Cancelled by admin: ${reason}` : "Cancelled by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await unitNightSchema.deleteMany({ booking: booking._id });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  sendBookingCancelledOrExpiredEmail({ booking, unit: unitDoc, kind: "cancelled" }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: wasPaid
      ? "Booking cancelled (refund due) and nights released"
      : "Booking cancelled and nights released",
    booking,
  });
});

// PATCH /api/v1/admin/bookings/:id/check-in
const checkInBooking = asyncHandler(async (req, res) => {
  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "confirmed") {
    return res.status(409).json({
      success: false,
      message: `Only confirmed bookings can check in (current status: ${booking.status})`,
    });
  }

  const now = new Date();
  booking.status = "checked_in";
  booking.checkedInAt = now;
  booking.statusHistory.push({
    status: "checked_in",
    note: "Guest checked in",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked in successfully",
    booking,
  });
});

// PATCH /api/v1/admin/bookings/:id/check-out
const checkOutBooking = asyncHandler(async (req, res) => {
  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "checked_in") {
    return res.status(409).json({
      success: false,
      message: `Only checked-in bookings can check out (current status: ${booking.status})`,
    });
  }

  const now = new Date();
  booking.status = "completed";
  booking.completedAt = now;
  booking.statusHistory.push({
    status: "completed",
    note: "Guest checked out and stay completed",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked out; booking completed",
    booking,
  });
});

// PATCH /api/v1/admin/bookings/:id/mark-paid
const markBookingPaid = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot mark booking as paid in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

  booking.status = "confirmed";
  booking.paymentStatus = "paid";
  booking.confirmedAt = now;
  booking.approvedAt = booking.approvedAt || now;
  booking.expiresAt = null;
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "confirmed",
    note: note || "Marked as paid by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();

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

  await invalidateCache("admin", "units", "public");

  const [unitDoc, catDoc] = await Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
  ]);
  sendBookingPaymentReceiptEmail({
    booking,
    unit: unitDoc,
    category: catDoc,
    payment: paymentDoc,
  }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking marked as paid and confirmed",
    booking,
  });
});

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
  if (!unit.isBookable || unit.assignedTenant) {
    return res.status(409).json({
      success: false,
      message: "Unit is not bookable (occupied by tenant or disabled)",
    });
  }

  const category = unit.category
    ? await categorySchema.findOne({ _id: unit.category }).lean()
    : null;
  if (!category) {
    return res.status(400).json({ success: false, message: "Unit has no assigned category" });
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
  const paid = Boolean(markPaid);
  const status = paid ? "confirmed" : "approved";
  const paymentStatus = paid ? "paid" : "unpaid";
  const expiresAt = paid
    ? null
    : new Date(now.getTime() + Number(property.approvedHoldHours || 12) * 60 * 60 * 1000);

  const booking = await bookingSchema.create({
    property: unit.property || property._id,
    code: generateBookingCode(),
    unit: unit._id,
    category: category._id,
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
    status,
    paymentStatus,
    expiresAt,
    approvedAt: now,
    confirmedAt: paid ? now : null,
    adminNotes: String(adminNotes || "").trim(),
    source: "admin_manual",
    statusHistory: [
      {
        status,
        note: paid ? "Manual booking created and marked paid by admin" : "Manual booking created by admin",
        actor: req.user?.email || "admin",
        at: now,
      },
    ],
  });

  const nightsList = enumerateNights(dateCheck.checkIn, dateCheck.checkOut);
  const nightDocs = nightsList.map((date) => ({
    property: unit.property || property._id,
    unit: unit._id,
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
  if (paid) {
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

  if (paid) {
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

// POST /api/v1/admin/blocks
const createMaintenanceBlock = asyncHandler(async (req, res) => {
  const { unitId, from, to, checkIn, checkOut, dates, reason = "Maintenance" } = req.body || {};

  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({ success: false, message: "Valid unitId is required" });
  }

  const unit = await unitSchema.findById(unitId).lean();
  if (!unit) {
    return res.status(404).json({ success: false, message: "Unit not found" });
  }

  let targetDates = [];
  if (Array.isArray(dates) && dates.length > 0) {
    for (const d of dates) {
      if (!isValidDateStr(d)) {
        return res.status(400).json({ success: false, message: `Invalid date: ${d}` });
      }
      targetDates.push(d.trim());
    }
    targetDates = [...new Set(targetDates)].sort();
  } else if (from && to) {
    if (!isValidDateStr(from) || !isValidDateStr(to)) {
      return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
    }
    const span = diffNights(from, to);
    if (span === null || span < 0 || span > 180) {
      return res.status(400).json({ success: false, message: "Block range must be 0 to 180 days" });
    }
    targetDates = enumerateInclusiveDates(from, to);
  } else if (checkIn && checkOut) {
    if (!isValidDateStr(checkIn) || !isValidDateStr(checkOut)) {
      return res.status(400).json({ success: false, message: "checkIn and checkOut must be YYYY-MM-DD" });
    }
    targetDates = enumerateNights(checkIn, checkOut);
  } else {
    return res.status(400).json({
      success: false,
      message: "Provide dates[], from/to, or checkIn/checkOut",
    });
  }

  if (targetDates.length === 0) {
    return res.status(400).json({ success: false, message: "No valid dates to block" });
  }

  await expireStaleBookings();

  const property = await getOrInitProperty();
  const blockDocs = targetDates.map((date) => ({
    property: unit.property || property._id,
    unit: unit._id,
    date,
    booking: null,
    kind: "block",
    blockReason: String(reason || "Maintenance").trim(),
  }));

  try {
    const inserted = await unitNightSchema.insertMany(blockDocs, { ordered: false });
    await invalidateCache("admin", "units", "public");
    return res.status(201).json({
      success: true,
      message: `Blocked ${inserted.length} night(s) for unit ${unit.unitNumber}`,
      blocks: inserted,
    });
  } catch (err) {
    // Roll back only the blocks inserted by this call (never touch existing rows)
    const insertedIds = err.insertedDocs?.map((d) => d._id) || [];
    if (insertedIds.length > 0) {
      await unitNightSchema.deleteMany({ _id: { $in: insertedIds }, kind: "block" });
    }

    if (isDuplicateKeyError(err)) {
      const conflicts = await unitNightSchema
        .find({ unit: unit._id, date: { $in: targetDates } })
        .select("date kind -_id")
        .sort({ date: 1 })
        .lean();
      return res.status(409).json({
        success: false,
        message: "Some dates are already occupied or blocked",
        conflicts,
      });
    }
    throw err;
  }
});

// DELETE /api/v1/admin/blocks (body or query: unitId + from/to or dates[]) OR /admin/blocks/:id
const removeMaintenanceBlock = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (id) {
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Invalid block ID" });
    }
    const deleted = await unitNightSchema.findOneAndDelete({ _id: id, kind: "block" });
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Maintenance block not found" });
    }
    await invalidateCache("admin", "units", "public");
    return res.status(200).json({ success: true, message: "Maintenance block removed" });
  }

  const source = { ...(req.query || {}), ...(req.body || {}) };
  const { unitId, from, to, dates } = source;
  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({ success: false, message: "Valid unitId is required" });
  }

  const filter = { unit: unitId, kind: "block" };
  if (Array.isArray(dates) && dates.length > 0) {
    filter.date = { $in: dates.map((d) => String(d).trim()) };
  } else if (from && to && isValidDateStr(from) && isValidDateStr(to)) {
    filter.date = { $gte: from, $lte: to };
  } else {
    return res.status(400).json({
      success: false,
      message: "Provide block id, dates[], or from & to range",
    });
  }

  const result = await unitNightSchema.deleteMany(filter);
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: `Removed ${result.deletedCount} maintenance block(s)`,
    deletedCount: result.deletedCount,
  });
});

// GET /api/v1/admin/calendar?from&to&category&floor
const getAdminCalendar = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const property = await getOrInitProperty();
  const today = getTodayInTimezone(property.timezone);
  const from = req.query.from ? String(req.query.from).trim() : today;
  const to = req.query.to ? String(req.query.to).trim() : addDays(from, 30);

  if (!isValidDateStr(from) || !isValidDateStr(to)) {
    return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
  }
  const span = diffNights(from, to);
  if (span === null || span < 0 || span > 90) {
    return res.status(400).json({ success: false, message: "Admin calendar range must be 0 to 90 days" });
  }

  const unitFilter = {};
  if (req.query.category) {
    const catParam = String(req.query.category).trim();
    if (mongoose.isValidObjectId(catParam)) {
      unitFilter.category = catParam;
    } else {
      const cat = await categorySchema.findOne({ slug: catParam.toLowerCase() }).select("_id").lean();
      if (cat) unitFilter.category = cat._id;
    }
  }
  if (req.query.floor) {
    const f = Number(req.query.floor);
    if (Number.isInteger(f) && f >= 1) unitFilter.floorLevel = f;
  }

  const units = await unitSchema
    .find(unitFilter)
    .populate("category", "name slug")
    .select("unitNumber floor floorLevel view isBookable assignedTenant category")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .lean();

  const nightDocs = await unitNightSchema
    .find({
      unit: { $in: units.map((u) => u._id) },
      date: { $gte: from, $lte: to },
    })
    .populate("booking", "code status guest checkIn checkOut")
    .lean();

  const nightsByUnit = new Map();
  for (const n of nightDocs) {
    const key = String(n.unit);
    if (!nightsByUnit.has(key)) nightsByUnit.set(key, new Map());
    nightsByUnit.get(key).set(n.date, n);
  }

  const dates = enumerateInclusiveDates(from, to);
  const matrix = units.map((unit) => {
    const unitMap = nightsByUnit.get(String(unit._id)) || new Map();
    const days = dates.map((date) => {
      if (!unit.isBookable || unit.assignedTenant) {
        return {
          date,
          status: "unavailable",
          reason: unit.assignedTenant ? "occupied_by_tenant" : "not_bookable",
        };
      }
      const entry = unitMap.get(date);
      if (!entry) return { date, status: "available" };
      if (entry.kind === "block") {
        return { date, status: "unavailable", kind: "block", blockId: entry._id, blockReason: entry.blockReason };
      }
      const st = entry.booking?.status;
      return {
        date,
        status: st === "pending" || st === "approved" ? "held" : "booked",
        kind: "booking",
        bookingId: entry.booking?._id,
        bookingCode: entry.booking?.code,
        bookingStatus: st,
        guestName: entry.booking?.guest?.name,
      };
    });

    return {
      _id: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      category: unit.category,
      isBookable: unit.isBookable && !unit.assignedTenant,
      days,
    };
  });

  return res.status(200).json({
    success: true,
    from,
    to,
    dates,
    units: matrix,
  });
});

// GET /api/v1/admin/contact-messages
const getContactMessages = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
  const filter = {};
  if (status) filter.status = String(status).trim();

  const [messages, total] = await Promise.all([
    contactMessageSchema.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    contactMessageSchema.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit) || 1,
    messages,
  });
});

// PATCH /api/v1/admin/contact-messages/:id
const updateContactMessage = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid message ID" });
  }

  const msg = await contactMessageSchema.findById(id);
  if (!msg) {
    return res.status(404).json({ success: false, message: "Contact message not found" });
  }

  const { status, adminNote } = req.body || {};
  if (status !== undefined) {
    if (!["new", "in_progress", "resolved"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "status must be one of new, in_progress, resolved",
      });
    }
    msg.status = status;
  }
  if (adminNote !== undefined) {
    msg.adminNote = String(adminNote).trim();
  }

  await msg.save();

  return res.status(200).json({
    success: true,
    message: "Contact message updated",
    contactMessage: msg,
  });
});

// GET /api/v1/admin/bookings/stats
const getAdminBookingStats = asyncHandler(async (req, res) => {
  await expireStaleBookings();
  const { from, to } = req.query;
  if ((from && !isValidDateStr(from)) || (to && !isValidDateStr(to))) {
    return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
  }
  const stats = await getBookingAnalytics({ from, to });
  return res.status(200).json({ success: true, stats });
});

module.exports = {
  getAdminBookings,
  getAdminBookingStats,
  getAdminBookingById,
  approveBooking,
  rejectBooking,
  adminCancelBooking,
  checkInBooking,
  checkOutBooking,
  markBookingPaid,
  createAdminBooking,
  createMaintenanceBlock,
  removeMaintenanceBlock,
  getAdminCalendar,
  getContactMessages,
  updateContactMessage,
};
