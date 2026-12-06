const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const {
  validateStayDates,
  enumerateNights,
} = require("../../helpers/booking/dates");
const { calculateBookingPricing } = require("../../helpers/booking/pricing");
const { generateBookingCode } = require("../../helpers/booking/bookingCode");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { signStatusToken } = require("../../helpers/booking/statusToken");
const {
  isDuplicateKeyError,
  buildBookingSnapshotFields,
  sanitizeBookingForGuest,
} = require("../../helpers/booking/bookingUtils");
const { parseNumber } = require("../../helpers/numbers");
const { invalidateCache } = require("../../middlewares/redisCache");
const {
  sendBookingSubmittedEmails,
  sendBookingApprovedEmail,
} = require("../../helpers/email/bookingEmails");
const {
  isStrictGuestEmail,
  isValidGuestPhone,
} = require("../../helpers/booking/guestValidation");

// POST /api/v1/public/bookings
const createPublicBooking = asyncHandler(async (req, res) => {
  if (typeof req.body?.website === "string" && req.body.website.length > 0) {
    return res.status(400).json({ success: false, message: "Invalid request" });
  }

  const {
    unitId,
    checkIn,
    checkOut,
    adults = 1,
    children = 0,
    guest = {},
  } = req.body || {};

  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res
      .status(400)
      .json({ success: false, message: "Valid unitId is required" });
  }

  if (!guest || typeof guest !== "object" || Array.isArray(guest)) {
    return res
      .status(400)
      .json({ success: false, message: "Guest details object is required" });
  }

  const guestName = typeof guest.name === "string" ? guest.name.trim() : "";
  const guestEmail =
    typeof guest.email === "string" ? guest.email.trim().toLowerCase() : "";
  const guestPhone = typeof guest.phone === "string" ? guest.phone.trim() : "";
  const guestCountry =
    typeof guest.country === "string" && guest.country.trim()
      ? guest.country.trim()
      : "Bangladesh";

  if (!guestName || guestName.length < 2) {
    return res
      .status(400)
      .json({ success: false, message: "Guest full name is required" });
  }
  if (!guestEmail || !isStrictGuestEmail(guestEmail)) {
    return res.status(400).json({
      success: false,
      message:
        "Please provide a valid real email address (fake or disposable emails are not accepted)",
    });
  }
  if (!guestPhone || !isValidGuestPhone(guestPhone)) {
    return res
      .status(400)
      .json({
        success: false,
        message: "Valid guest phone number is required",
      });
  }

  const parsedAdults = parseNumber(adults, "adults", {
    required: true,
    min: 1,
    integer: true,
  });
  if (parsedAdults.error) {
    return res
      .status(400)
      .json({ success: false, message: parsedAdults.error });
  }
  const parsedChildren = parseNumber(children, "children", {
    min: 0,
    integer: true,
  });
  if (parsedChildren.error) {
    return res
      .status(400)
      .json({ success: false, message: parsedChildren.error });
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
    ? await categorySchema
        .findOne({ _id: unit.category, isActive: true })
        .lean()
    : null;
  if (!category) {
    return res.status(400).json({
      success: false,
      message: "Unit does not belong to an active booking category",
    });
  }

  const categoryDateCheck = validateStayDates({
    checkIn,
    checkOut,
    property,
    category,
  });
  if (categoryDateCheck.error) {
    return res
      .status(400)
      .json({ success: false, message: categoryDateCheck.error });
  }

  if (totalGuests > category.maxGuests) {
    return res.status(400).json({
      success: false,
      message: `Maximum ${category.maxGuests} guest(s) allowed for ${category.name}`,
    });
  }

  await expireStaleBookings();

  // Idempotency: return existing active (pending/approved, not expired) booking for same email+unit+checkIn+checkOut
  const existingActive = await bookingSchema
    .findOne({
      unit: unit._id,
      "guest.email": guestEmail,
      checkIn: dateCheck.checkIn,
      checkOut: dateCheck.checkOut,
      status: { $in: ["pending", "approved"] },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    })
    .lean();

  if (existingActive) {
    return res.status(200).json({
      success: true,
      message:
        existingActive.status === "approved"
          ? "Booking approved. Please complete payment before the hold expires."
          : "Booking request submitted. Awaiting admin approval.",
      statusToken: signStatusToken(existingActive.code),
      booking: sanitizeBookingForGuest({
        ...existingActive,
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
      }),
    });
  }

  // Cap active holds per guest email or phone (last 10 digits)
  const maxHoldsRaw = Number(process.env.MAX_ACTIVE_HOLDS_PER_CONTACT || 2);
  const maxActiveHolds =
    Number.isFinite(maxHoldsRaw) && maxHoldsRaw > 0 ? maxHoldsRaw : 2;
  const phoneDigits = guestPhone.replace(/\D/g, "");
  const last10 = phoneDigits.slice(-10);

  const contactOr = [{ "guest.email": guestEmail }];
  if (last10.length > 0) {
    const pattern = `${last10.split("").join("\\D*")}$`;
    contactOr.push({ "guest.phone": { $regex: pattern } });
  }

  const activeHoldCount = await bookingSchema.countDocuments({
    status: { $in: ["pending", "approved"] },
    expiresAt: { $gt: new Date() },
    $or: contactOr,
  });

  if (activeHoldCount >= maxActiveHolds) {
    return res.status(429).json({
      success: false,
      message: `Maximum active booking holds (${maxActiveHolds}) reached for this email or phone. Complete or cancel an existing booking first.`,
    });
  }

  const pricing = calculateBookingPricing({
    category,
    unit,
    property,
    nights: dateCheck.nights,
  });

  const nightsList = enumerateNights(dateCheck.checkIn, dateCheck.checkOut);
  const now = new Date();
  const isInstantMode = property.approvalMode === "instant";

  let initialStatus = "pending";
  let approvedAt = null;
  let expiresAt = null;

  if (isInstantMode) {
    initialStatus = "approved";
    approvedAt = now;
    const rawHoldMinutes = Number(property.paymentHoldMinutes || 30);
    const paymentHoldMinutes = Math.min(1440, Math.max(5, rawHoldMinutes));
    expiresAt = new Date(now.getTime() + paymentHoldMinutes * 60 * 1000);
  } else {
    const pendingHoldHours = Number(property.pendingHoldHours || 24);
    expiresAt = new Date(now.getTime() + pendingHoldHours * 60 * 60 * 1000);
  }

  const snapshots = buildBookingSnapshotFields({ unit, category });

  let authenticatedUserId = null;
  if (req.cookies?.accTkn && process.env.JWT_SEC) {
    try {
      const decoded = jwt.verify(req.cookies.accTkn, process.env.JWT_SEC);
      if (decoded?._id && mongoose.isValidObjectId(decoded._id)) {
        authenticatedUserId = decoded._id;
      }
    } catch {
      // Ignore expired/invalid optional cookie
    }
  }

  let booking = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      booking = await bookingSchema.create({
        property: unit.property || property._id,
        user: authenticatedUserId,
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
        paymentStatus: "unpaid",
        expiresAt,
        approvedAt,
        source: "online",
        statusHistory: [
          {
            status: initialStatus,
            note: isInstantMode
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
        message: "Selected dates are no longer available for this unit",
        occupiedDates: conflicts.map((c) => c.date),
      });
    }

    throw err;
  }

  await invalidateCache("admin", "units", "public");

  if (isInstantMode) {
    sendBookingApprovedEmail({ booking, unit, category, property }).catch(
      () => {},
    );
  } else {
    sendBookingSubmittedEmails({ booking, unit, category, property }).catch(
      () => {},
    );
  }

  const statusToken = signStatusToken(booking.code);

  const responseMessage = isInstantMode
    ? "Booking approved. Please complete payment before the hold expires."
    : "Booking request submitted. Awaiting admin approval.";

  return res.status(201).json({
    success: true,
    message: responseMessage,
    statusToken,
    booking: sanitizeBookingForGuest({
      ...booking.toObject(),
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
    }),
  });
});

module.exports = { createPublicBooking };
