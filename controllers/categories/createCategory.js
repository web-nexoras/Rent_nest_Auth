const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const propertySchema = require("../../models/propertySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { uploadCloudinary } = require("../../helpers/cloudinary/cloudinaryUtils");
const { parseNumber } = require("../../helpers/numbers");
const { assertPricingMonotonic } = require("../../helpers/booking/pricing");
const { toSlug, parseStringArray, parseBoolean } = require("../../helpers/categories/categoryUtils");

const ALLOWED_TIERS = ["economy", "comfort", "luxury"];

// Admin: create category + images
const createCategory = asyncHandler(async (req, res) => {
  const body = req.body || {};

  // 1. Validate required text fields (name, slug, tier)
  const cleanName = typeof body.name === "string" ? body.name.trim() : "";
  if (!cleanName) {
    return res.status(400).json({ success: false, message: "Category name is required" });
  }

  const cleanSlug = toSlug(body.slug || cleanName);
  if (!cleanSlug) {
    return res.status(400).json({ success: false, message: "Valid category slug is required" });
  }

  if (!ALLOWED_TIERS.includes(body.tier)) {
    return res.status(400).json({
      success: false,
      message: "tier must be one of: economy, comfort, luxury",
    });
  }

  const existing = await categorySchema.findOne({ slug: cleanSlug });
  if (existing) {
    return res.status(409).json({ success: false, message: "Category slug already exists" });
  }

  // 2. Load parent Property document
  let propertyDoc = null;
  if (body.property) {
    if (!mongoose.isValidObjectId(body.property)) {
      return res.status(400).json({ success: false, message: "Invalid property ID" });
    }
    propertyDoc = await propertySchema.findById(body.property).lean();
    if (!propertyDoc) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
  } else {
    propertyDoc = await getOrInitProperty();
  }

  // 3. Validate numeric fields one by one
  const sizeCheck = parseNumber(body.sizeSqft, "sizeSqft", { required: true, min: 0 });
  if (sizeCheck.error) return res.status(400).json({ success: false, message: sizeCheck.error });

  const bedroomsCheck = parseNumber(body.bedrooms, "bedrooms", { required: true, min: 0, integer: true });
  if (bedroomsCheck.error) return res.status(400).json({ success: false, message: bedroomsCheck.error });

  const maxGuestsCheck = parseNumber(body.maxGuests, "maxGuests", { required: true, min: 1, integer: true });
  if (maxGuestsCheck.error) return res.status(400).json({ success: false, message: maxGuestsCheck.error });

  const nightlyRateCheck = parseNumber(body.nightlyRate, "nightlyRate", { required: true, min: 0 });
  if (nightlyRateCheck.error) return res.status(400).json({ success: false, message: nightlyRateCheck.error });

  const monthlyRateCheck = parseNumber(body.monthlyRate, "monthlyRate", { required: true, min: 0 });
  if (monthlyRateCheck.error) return res.status(400).json({ success: false, message: monthlyRateCheck.error });

  const bathroomsCheck = parseNumber(body.bathrooms, "bathrooms", { min: 1, integer: true });
  if (bathroomsCheck.error) return res.status(400).json({ success: false, message: bathroomsCheck.error });

  const weeklyDiscountCheck = parseNumber(body.weeklyDiscountPercent, "weeklyDiscountPercent", { min: 0, max: 100 });
  if (weeklyDiscountCheck.error) return res.status(400).json({ success: false, message: weeklyDiscountCheck.error });

  const fortnightDiscountCheck = parseNumber(body.fortnightDiscountPercent, "fortnightDiscountPercent", {
    min: 0,
    max: 90,
  });
  if (fortnightDiscountCheck.error) {
    return res.status(400).json({ success: false, message: fortnightDiscountCheck.error });
  }

  let resolvedMinNights = null;
  if (body.minNights !== undefined && body.minNights !== null && body.minNights !== "") {
    const minNightsCheck = parseNumber(body.minNights, "minNights", { min: 1, integer: true });
    if (minNightsCheck.error) {
      return res.status(400).json({ success: false, message: minNightsCheck.error });
    }
    resolvedMinNights = minNightsCheck.value;
  }

  const finalWeeklyDiscount = weeklyDiscountCheck.value ?? 10;
  const finalFortnightDiscount = fortnightDiscountCheck.value ?? 0;

  // 4. Verify longer stays never cost less than shorter stays
  try {
    assertPricingMonotonic(
      {
        name: cleanName,
        slug: cleanSlug,
        nightlyRate: nightlyRateCheck.value,
        weeklyDiscountPercent: finalWeeklyDiscount,
        fortnightDiscountPercent: finalFortnightDiscount,
        monthlyRate: monthlyRateCheck.value,
      },
      propertyDoc,
    );
  } catch (err) {
    return res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }

  // 5. Handle optional uploaded images
  const imageUrls = parseStringArray(body.images) || [];
  if (req.files && req.files.length > 0) {
    for (const file of req.files) {
      const url = await uploadCloudinary({
        mimetype: file.mimetype,
        imgBuffer: file.buffer,
      });
      imageUrls.push(url);
    }
  }

  const activeFlag = parseBoolean(body.isActive);
  const isCategoryActive = activeFlag === undefined ? true : activeFlag;
  const cleanBedType =
    typeof body.bedType === "string" && body.bedType.trim() ? body.bedType.trim() : "Queen Bed";

  // 6. Save category
  const category = await categorySchema.create({
    property: propertyDoc._id,
    name: cleanName,
    slug: cleanSlug,
    tier: body.tier,
    description: typeof body.description === "string" ? body.description.trim() : "",
    images: imageUrls,
    amenities: parseStringArray(body.amenities) || [],
    sizeSqft: sizeCheck.value,
    bedrooms: bedroomsCheck.value,
    bathrooms: bathroomsCheck.value ?? 1,
    maxGuests: maxGuestsCheck.value,
    bedType: cleanBedType,
    nightlyRate: nightlyRateCheck.value,
    weeklyDiscountPercent: finalWeeklyDiscount,
    fortnightDiscountPercent: finalFortnightDiscount,
    monthlyRate: monthlyRateCheck.value,
    minNights: resolvedMinNights,
    isActive: isCategoryActive,
  });

  return res.status(201).json({
    success: true,
    message: "Category created successfully",
    category,
  });
});

module.exports = { createCategory };
