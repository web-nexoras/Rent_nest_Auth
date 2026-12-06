const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { validateStayDates } = require("../../helpers/booking/dates");
const { calculateBookingPricing } = require("../../helpers/booking/pricing");
const { parseNumber } = require("../../helpers/numbers");

// POST /api/v1/public/quote
const getBookingQuote = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const checkIn = body.checkIn;
  const checkOut = body.checkOut;

  // 1. Validate dates against property rules
  const property = await getOrInitProperty();
  const dateCheck = validateStayDates({ checkIn, checkOut, property });
  if (dateCheck.error) {
    return res.status(400).json({ success: false, message: dateCheck.error });
  }

  // 2. Validate guest counts
  const parsedAdults = parseNumber(body.adults ?? 1, "adults", { required: true, min: 1, integer: true });
  if (parsedAdults.error) {
    return res.status(400).json({ success: false, message: parsedAdults.error });
  }

  const parsedChildren = parseNumber(body.children ?? 0, "children", { min: 0, integer: true });
  if (parsedChildren.error) {
    return res.status(400).json({ success: false, message: parsedChildren.error });
  }

  const childrenCount = parsedChildren.value || 0;
  const totalGuests = parsedAdults.value + childrenCount;

  // 3. Find the target unit and/or category
  let unit = null;
  let category = null;

  if (body.unitId) {
    if (!mongoose.isValidObjectId(body.unitId)) {
      return res.status(400).json({ success: false, message: "Invalid unitId" });
    }
    unit = await unitSchema.findById(body.unitId).lean();
    if (!unit) {
      return res.status(404).json({ success: false, message: "Unit not found" });
    }
    if (!unit.isBookable || unit.assignedTenant) {
      return res.status(400).json({ success: false, message: "Unit is not available for booking" });
    }
    if (unit.category) {
      category = await categorySchema.findOne({ _id: unit.category, isActive: true }).lean();
    }
  } else if (body.categoryId) {
    if (!mongoose.isValidObjectId(body.categoryId)) {
      return res.status(400).json({ success: false, message: "Invalid categoryId" });
    }
    category = await categorySchema.findOne({ _id: body.categoryId, isActive: true }).lean();
  } else if (body.categorySlug) {
    const cleanSlug = String(body.categorySlug).trim().toLowerCase();
    category = await categorySchema.findOne({ slug: cleanSlug, isActive: true }).lean();
  } else {
    return res.status(400).json({
      success: false,
      message: "Either unitId or categoryId/categorySlug is required",
    });
  }

  if (!category) {
    return res.status(404).json({ success: false, message: "Active category not found" });
  }

  // 4. Enforce category-specific minimum stay and guest limit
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

  // 5. Calculate price breakdown
  const pricing = calculateBookingPricing({
    category,
    unit,
    property,
    nights: dateCheck.nights,
  });

  let unitSummary = null;
  if (unit) {
    unitSummary = {
      _id: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      view: unit.view,
      nightlyPremium: unit.nightlyPremium,
    };
  }

  const effectiveMinNights = category.minNights ?? property.minNights ?? 1;

  return res.status(200).json({
    success: true,
    quote: {
      ...pricing,
      checkIn: dateCheck.checkIn,
      checkOut: dateCheck.checkOut,
      adults: parsedAdults.value,
      children: childrenCount,
      guests: totalGuests,
      category: {
        _id: category._id,
        name: category.name,
        slug: category.slug,
        maxGuests: category.maxGuests,
        minNights: effectiveMinNights,
      },
      unit: unitSummary,
    },
  });
});

module.exports = { getBookingQuote };
