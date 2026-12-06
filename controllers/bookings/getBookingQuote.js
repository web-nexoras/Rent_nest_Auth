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
  const { unitId, categoryId, categorySlug, checkIn, checkOut, adults = 1, children = 0 } =
    req.body || {};

  const property = await getOrInitProperty();
  const dateCheck = validateStayDates({ checkIn, checkOut, property });
  if (dateCheck.error) {
    return res.status(400).json({ success: false, message: dateCheck.error });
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

  let unit = null;
  let category = null;

  if (unitId) {
    if (!mongoose.isValidObjectId(unitId)) {
      return res.status(400).json({ success: false, message: "Invalid unitId" });
    }
    unit = await unitSchema.findById(unitId).lean();
    if (!unit) {
      return res.status(404).json({ success: false, message: "Unit not found" });
    }
    if (!unit.isBookable || unit.assignedTenant) {
      return res.status(400).json({ success: false, message: "Unit is not available for booking" });
    }
    if (unit.category) {
      category = await categorySchema.findOne({ _id: unit.category, isActive: true }).lean();
    }
  } else if (categoryId || categorySlug) {
    const query = categoryId
      ? mongoose.isValidObjectId(categoryId)
        ? { _id: categoryId, isActive: true }
        : null
      : { slug: String(categorySlug).trim().toLowerCase(), isActive: true };

    if (!query) {
      return res.status(400).json({ success: false, message: "Invalid categoryId" });
    }
    category = await categorySchema.findOne(query).lean();
  } else {
    return res.status(400).json({
      success: false,
      message: "Either unitId or categoryId/categorySlug is required",
    });
  }

  if (!category) {
    return res.status(404).json({ success: false, message: "Active category not found" });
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

  const pricing = calculateBookingPricing({
    category,
    unit,
    property,
    nights: dateCheck.nights,
  });

  return res.status(200).json({
    success: true,
    quote: {
      ...pricing,
      checkIn: dateCheck.checkIn,
      checkOut: dateCheck.checkOut,
      adults: parsedAdults.value,
      children: parsedChildren.value || 0,
      guests: totalGuests,
      category: {
        _id: category._id,
        name: category.name,
        slug: category.slug,
        maxGuests: category.maxGuests,
        minNights: category.minNights ?? property.minNights ?? 1,
      },
      unit: unit
        ? {
            _id: unit._id,
            unitNumber: unit.unitNumber,
            floor: unit.floor,
            floorLevel: unit.floorLevel,
            view: unit.view,
            nightlyPremium: unit.nightlyPremium,
          }
        : null,
    },
  });
});

module.exports = { getBookingQuote };
