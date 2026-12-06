const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const propertySchema = require("../../models/propertySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const {
  uploadCloudinary,
  destroyFromCloudinary,
} = require("../../helpers/cloudinary/cloudinaryUtils");
const { parseNumber } = require("../../helpers/numbers");
const { assertPricingMonotonic } = require("../../helpers/booking/pricing");
const { toSlug, parseStringArray, parseBoolean } = require("../../helpers/categories/categoryUtils");

// Admin: update category + images
const updateCategory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const category = await categorySchema.findById(id);
  if (!category) {
    return res.status(404).json({ success: false, message: "Category not found" });
  }

  const {
    name,
    slug,
    tier,
    description,
    amenities,
    images: bodyImages,
    replaceImages,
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

  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ success: false, message: "Category name cannot be empty" });
    }
    category.name = name.trim();
  }

  if (slug !== undefined) {
    const cleanSlug = toSlug(slug);
    if (!cleanSlug) {
      return res.status(400).json({ success: false, message: "Invalid category slug" });
    }
    const conflict = await categorySchema.findOne({ slug: cleanSlug, _id: { $ne: id } });
    if (conflict) {
      return res.status(409).json({ success: false, message: "Category slug already exists" });
    }
    category.slug = cleanSlug;
  }

  if (tier !== undefined) {
    if (!["economy", "comfort", "luxury"].includes(tier)) {
      return res.status(400).json({
        success: false,
        message: "tier must be one of: economy, comfort, luxury",
      });
    }
    category.tier = tier;
  }

  if (description !== undefined) category.description = String(description).trim();
  if (bedType !== undefined) category.bedType = String(bedType).trim();

  if (amenities !== undefined) {
    category.amenities = parseStringArray(amenities) || [];
  }

  if (isActive !== undefined) {
    const activeFlag = parseBoolean(isActive);
    if (activeFlag === undefined) {
      return res.status(400).json({ success: false, message: "isActive must be a boolean" });
    }
    category.isActive = activeFlag;
  }

  const numFields = [
    ["sizeSqft", sizeSqft, { min: 0 }],
    ["bedrooms", bedrooms, { min: 0, integer: true }],
    ["bathrooms", bathrooms, { min: 1, integer: true }],
    ["maxGuests", maxGuests, { min: 1, integer: true }],
    ["nightlyRate", nightlyRate, { min: 0 }],
    ["weeklyDiscountPercent", weeklyDiscountPercent, { min: 0, max: 100 }],
    ["fortnightDiscountPercent", fortnightDiscountPercent, { min: 0, max: 90 }],
    ["monthlyRate", monthlyRate, { min: 0 }],
  ];

  for (const [key, raw, opts] of numFields) {
    if (raw === undefined) continue;
    const parsed = parseNumber(raw, key, opts);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }
    category[key] = parsed.value;
  }

  if (minNights !== undefined) {
    if (minNights === null || minNights === "") {
      category.minNights = null;
    } else {
      const parsedMin = parseNumber(minNights, "minNights", { min: 1, integer: true });
      if (parsedMin.error) {
        return res.status(400).json({ success: false, message: parsedMin.error });
      }
      category.minNights = parsedMin.value;
    }
  }

  const propertyDoc =
    (category.property ? await propertySchema.findById(category.property).lean() : null) ||
    (await getOrInitProperty());

  try {
    assertPricingMonotonic(category, propertyDoc);
  } catch (err) {
    return res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }

  const uploadedUrls = [];
  if (req.files?.length) {
    for (const file of req.files) {
      const url = await uploadCloudinary({
        mimetype: file.mimetype,
        imgBuffer: file.buffer,
      });
      uploadedUrls.push(url);
    }
  }

  const shouldReplace = parseBoolean(replaceImages) === true;
  if (bodyImages !== undefined || uploadedUrls.length > 0) {
    const nextList =
      bodyImages !== undefined
        ? [...(parseStringArray(bodyImages) || []), ...uploadedUrls]
        : shouldReplace
          ? uploadedUrls
          : [...(category.images || []), ...uploadedUrls];

    const removed = (category.images || []).filter((oldUrl) => !nextList.includes(oldUrl));
    for (const oldUrl of removed) {
      try {
        await destroyFromCloudinary(oldUrl);
      } catch (err) {
        console.error("Category image cleanup error:", err.message);
      }
    }

    category.images = nextList;
  }

  await category.save();

  return res.status(200).json({
    success: true,
    message: "Category updated successfully",
    category,
  });
});

module.exports = { updateCategory };
