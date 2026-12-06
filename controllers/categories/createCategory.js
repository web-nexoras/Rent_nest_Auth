const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const propertySchema = require("../../models/propertySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { uploadCloudinary } = require("../../helpers/cloudinary/cloudinaryUtils");
const { parseNumber } = require("../../helpers/numbers");
const { assertPricingMonotonic } = require("../../helpers/booking/pricing");
const { toSlug, parseStringArray, parseBoolean } = require("../../helpers/categories/categoryUtils");

// Admin: create category + images
const createCategory = asyncHandler(async (req, res) => {
  const {
    property,
    name,
    slug,
    tier,
    description,
    amenities,
    images: bodyImages,
    sizeSqft,
    bedrooms,
    bathrooms,
    maxGuests,
    bedType,
    nightlyRate,
    weeklyDiscountPercent,
    fortnightDiscountPercent,
    monthlyRate,
    minNights,
    isActive,
  } = req.body || {};

  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName) {
    return res.status(400).json({ success: false, message: "Category name is required" });
  }

  const cleanSlug = toSlug(slug || cleanName);
  if (!cleanSlug) {
    return res.status(400).json({ success: false, message: "Valid category slug is required" });
  }

  if (!["economy", "comfort", "luxury"].includes(tier)) {
    return res.status(400).json({
      success: false,
      message: "tier must be one of: economy, comfort, luxury",
    });
  }

  const existing = await categorySchema.findOne({ slug: cleanSlug });
  if (existing) {
    return res.status(409).json({ success: false, message: "Category slug already exists" });
  }

  let propertyDoc = null;
  if (property) {
    if (!mongoose.isValidObjectId(property)) {
      return res.status(400).json({ success: false, message: "Invalid property ID" });
    }
    propertyDoc = await propertySchema.findById(property).lean();
    if (!propertyDoc) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
  } else {
    propertyDoc = await getOrInitProperty();
  }
  const propertyId = propertyDoc._id;

  const requiredNums = [
    ["sizeSqft", sizeSqft, { required: true, min: 0 }],
    ["bedrooms", bedrooms, { required: true, min: 0, integer: true }],
    ["maxGuests", maxGuests, { required: true, min: 1, integer: true }],
    ["nightlyRate", nightlyRate, { required: true, min: 0 }],
    ["monthlyRate", monthlyRate, { required: true, min: 0 }],
    ["bathrooms", bathrooms, { min: 1, integer: true }],
    ["weeklyDiscountPercent", weeklyDiscountPercent, { min: 0, max: 100 }],
    ["fortnightDiscountPercent", fortnightDiscountPercent, { min: 0, max: 90 }],
  ];

  const parsedNums = {};
  for (const [key, raw, opts] of requiredNums) {
    const resNum = parseNumber(raw, key, opts);
    if (resNum.error) {
      return res.status(400).json({ success: false, message: resNum.error });
    }
    parsedNums[key] = resNum.value;
  }

  let resolvedMinNights = null;
  if (minNights !== undefined && minNights !== null && minNights !== "") {
    const parsedMinNights = parseNumber(minNights, "minNights", { min: 1, integer: true });
    if (parsedMinNights.error) {
      return res.status(400).json({ success: false, message: parsedMinNights.error });
    }
    resolvedMinNights = parsedMinNights.value;
  }

  const candidateCategory = {
    name: cleanName,
    slug: cleanSlug,
    nightlyRate: parsedNums.nightlyRate,
    weeklyDiscountPercent: parsedNums.weeklyDiscountPercent ?? 10,
    fortnightDiscountPercent: parsedNums.fortnightDiscountPercent ?? 0,
    monthlyRate: parsedNums.monthlyRate,
  };

  try {
    assertPricingMonotonic(candidateCategory, propertyDoc);
  } catch (err) {
    return res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }

  const imageUrls = parseStringArray(bodyImages) || [];
  if (req.files?.length) {
    for (const file of req.files) {
      const url = await uploadCloudinary({
        mimetype: file.mimetype,
        imgBuffer: file.buffer,
      });
      imageUrls.push(url);
    }
  }

  const activeFlag = parseBoolean(isActive);

  const category = await categorySchema.create({
    property: propertyId,
    name: cleanName,
    slug: cleanSlug,
    tier,
    description: typeof description === "string" ? description.trim() : "",
    images: imageUrls,
    amenities: parseStringArray(amenities) || [],
    sizeSqft: parsedNums.sizeSqft,
    bedrooms: parsedNums.bedrooms,
    bathrooms: parsedNums.bathrooms ?? 1,
    maxGuests: parsedNums.maxGuests,
    bedType: typeof bedType === "string" && bedType.trim() ? bedType.trim() : "Queen Bed",
    nightlyRate: parsedNums.nightlyRate,
    weeklyDiscountPercent: parsedNums.weeklyDiscountPercent ?? 10,
    fortnightDiscountPercent: parsedNums.fortnightDiscountPercent ?? 0,
    monthlyRate: parsedNums.monthlyRate,
    minNights: resolvedMinNights,
    isActive: activeFlag !== undefined ? activeFlag : true,
  });

  return res.status(201).json({
    success: true,
    message: "Category created successfully",
    category,
  });
});

module.exports = { createCategory };
