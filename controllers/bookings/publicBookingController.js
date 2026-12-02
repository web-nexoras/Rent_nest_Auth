const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../property/propertyController");
const {
  validateStayDates,
  isValidDateStr,
  diffNights,
  enumerateNights,
  getTodayInTimezone,
  addDays,
} = require("../../helpers/booking/dates");
const { calculateBookingPricing } = require("../../helpers/booking/pricing");
const { generateBookingCode } = require("../../helpers/booking/bookingCode");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getAvailableUnits, getUnitCalendar } = require("../../helpers/booking/availability");
const { parseNumber } = require("../../helpers/numbers");
const { invalidateCache } = require("../../middlewares/redisCache");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isDuplicateKeyError = (err) => {
  if (!err) return false;
  if (err.code === 11000) return true;
  if (Array.isArray(err.writeErrors) && err.writeErrors.some((w) => w.code === 11000)) return true;
  if (err.name === "MongoBulkWriteError" && err.code === 11000) return true;
  return false;
};

// GET /api/v1/public/availability?checkIn&checkOut&guests&category&floor
const checkAvailability = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const { checkIn, checkOut, guests = 1, category, floor } = req.query;
  const property = await getOrInitProperty();

  const dateCheck = validateStayDates({ checkIn, checkOut, property });
  if (dateCheck.error) {
    return res.status(400).json({ success: false, message: dateCheck.error });
  }

  const parsedGuests = parseNumber(guests, "guests", { min: 1, integer: true });
  if (parsedGuests.error) {
    return res.status(400).json({ success: false, message: parsedGuests.error });
  }

  const result = await getAvailableUnits({
    property,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    guests: parsedGuests.value || 1,
    categoryFilter: category,
    floorFilter: floor,
  });

  return res.status(200).json({
    success: true,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    guests: parsedGuests.value || 1,
    ...result,
  });
});

// GET /api/v1/public/units/:id/calendar?from&to
const getPublicUnitCalendar = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid unit ID" });
  }

  const unit = await unitSchema
    .findById(id)
    .select("unitNumber floor floorLevel view isBookable assignedTenant category")
    .lean();

  if (!unit) {
    return res.status(404).json({ success: false, message: "Unit not found" });
  }

  const property = await getOrInitProperty();
  const today = getTodayInTimezone(property.timezone);
  const from = req.query.from ? String(req.query.from).trim() : today;
  const to = req.query.to ? String(req.query.to).trim() : addDays(from, 30);

  if (!isValidDateStr(from) || !isValidDateStr(to)) {
    return res.status(400).json({
      success: false,
      message: "from and to must be valid YYYY-MM-DD dates",
    });
  }

  const span = diffNights(from, to);
  if (span === null || span < 0 || span > 180) {
    return res.status(400).json({
      success: false,
      message: "Calendar range must be between 0 and 180 days",
    });
  }

  const days = await getUnitCalendar({ unit, from, to });

  return res.status(200).json({
    success: true,
    unit: {
      _id: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      view: unit.view,
      isBookable: unit.isBookable && !unit.assignedTenant,
    },
    from,
    to,
    days,
  });
});

// POST /api/v1/public/bookings
const createPublicBooking = asyncHandler(async (req, res) => {
  const {
    unitId,
    checkIn,
    checkOut,
    adults = 1,
    children = 0,
    guest = {},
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

  if (!guestName || guestName.length < 2) {
    return res.status(400).json({ success: false, message: "Guest full name is required" });
  }
  if (!guestEmail || !EMAIL_REGEX.test(guestEmail)) {
    return res.status(400).json({ success: false, message: "Valid guest email is required" });
  }
  if (!guestPhone || guestPhone.length < 6) {
    return res.status(400).json({ success: false, message: "Valid guest phone number is required" });
  }

  const parsedAdults = parseNumber(adults, "adults", { required: true, min: 1, integer: true });
  if (parsedAdults.error) {
    return res.status(400).json({ success: false, message: parsedAdults.error });
  }
  const parsedChildren = parseNumber(children, "children", { min: 0, integer: true });
  if (parsedChildren.error) {
    return res.status(400).json({ success: false, message: parsedChildren.error });
  }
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
      message: "This unit is currently unavailable for short-term booking",
    });
  }

  const category = unit.category
    ? await categorySchema.findOne({ _id: unit.category, isActive: true }).lean()
    : null;
  if (!category) {
    return res.status(400).json({
      success: false,
      message: "Unit does not belong to an active booking category",
    });
  }

  if (totalGuests > category.maxGuests) {
    return res.status(400).json({
      success: false,
      message: `Maximum ${category.maxGuests} guest(s) allowed for ${category.name}`,
    });
  }

  // Expire stale holds before locking nights
  await expireStaleBookings();

  const pricing = calculateBookingPricing({
    category,
    unit,
    property,
    nights: dateCheck.nights,
  });

  const nightsList = enumerateNights(dateCheck.checkIn, dateCheck.checkOut);
  const now = new Date();
  const isInstant = property.approvalMode === "instant";
  const initialStatus = isInstant ? "approved" : "pending";
  const holdHours = isInstant
    ? Number(property.approvedHoldHours || 12)
    : Number(property.pendingHoldHours || 24);
  const expiresAt = new Date(now.getTime() + holdHours * 60 * 60 * 1000);

  let booking = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      booking = await bookingSchema.create({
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
        status: initialStatus,
        paymentStatus: "unpaid",
        expiresAt,
        approvedAt: isInstant ? now : null,
        source: "online",
        statusHistory: [
          {
            status: initialStatus,
            note: isInstant
              ? "Booking created and auto-approved (instant mode)"
              : "Booking request submitted by guest",
            actor: "guest",
            at: now,
          },
        ],
      });
      break;
    } catch (err) {
      if (isDuplicateKeyError(err) && attempt < 4) continue;
      throw err;
    }
  }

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
    // Roll back booking and any partial UnitNight rows inserted during this attempt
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
        message: "Selected dates are no longer available for this unit",
        occupiedDates: conflicts.map((c) => c.date),
      });
    }

    throw err;
  }

  await invalidateCache("admin", "units", "public");

  return res.status(201).json({
    success: true,
    message: isInstant
      ? "Booking approved. Please complete payment before the hold expires."
      : "Booking request submitted. Awaiting admin approval.",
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
      pricing: booking.pricing,
      expiresAt: booking.expiresAt,
      unit: {
        _id: unit._id,
        unitNumber: unit.unitNumber,
        floor: unit.floor,
        view: unit.view,
      },
      category: {
        _id: category._id,
        name: category.name,
        slug: category.slug,
      },
      guest: booking.guest,
    },
  });
});

module.exports = {
  checkAvailability,
  getPublicUnitCalendar,
  createPublicBooking,
};
