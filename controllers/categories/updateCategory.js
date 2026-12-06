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

const ALLOWED_TIERS = ["economy", "comfort", "luxury"];

function setOptionalCategoryNumber(category, fieldName, rawValue, rules) {
  if (rawValue === undefined) {
    return null;
  }
  const result = parseNumber(rawValue, fieldName, rules);
  if (result.error) {
    return result.error;
  }
  category[fieldName] = result.value;
  return null;
}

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

  const body = req.body || {};

  // 1. Validate text and status fields
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return res.status(400).json({ success: false, message: "Category name cannot be empty" });
    }
    category.name = body.name.trim();
  }

  if (body.slug !== undefined) {
    const cleanSlug = toSlug(body.slug);
    if (!cleanSlug) {
      return res.status(400).json({ success: false, message: "Invalid category slug" });
    }
    const conflict = await categorySchema.findOne({ slug: cleanSlug, _id: { $ne: id } });
    if (conflict) {
      return res.status(409).json({ success: false, message: "Category slug already exists" });
    }
    category.slug = cleanSlug;
  }

  if (body.tier !== undefined) {
    if (!ALLOWED_TIERS.includes(body.tier)) {
      return res.status(400).json({
        success: false,
        message: "tier must be one of: economy, comfort, luxury",
      });
    }
    category.tier = body.tier;
  }

  if (body.description !== undefined) {
    category.description = String(body.description).trim();
  }
  if (body.bedType !== undefined) {
    category.bedType = String(body.bedType).trim();
  }
  if (body.amenities !== undefined) {
    category.amenities = parseStringArray(body.amenities) || [];
  }

  if (body.isActive !== undefined) {
    const activeFlag = parseBoolean(body.isActive);
    if (activeFlag === undefined) {
      return res.status(400).json({ success: false, message: "isActive must be a boolean" });
    }
    category.isActive = activeFlag;
  }

  // 2. Validate numeric rates and room dimensions
  const numberError =
    setOptionalCategoryNumber(category, "sizeSqft", body.sizeSqft, { min: 0 }) ||
    setOptionalCategoryNumber(category, "bedrooms", body.bedrooms, { min: 0, integer: true }) ||
    setOptionalCategoryNumber(category, "bathrooms", body.bathrooms, { min: 1, integer: true }) ||
    setOptionalCategoryNumber(category, "maxGuests", body.maxGuests, { min: 1, integer: true }) ||
    setOptionalCategoryNumber(category, "nightlyRate", body.nightlyRate, { min: 0 }) ||
    setOptionalCategoryNumber(category, "weeklyDiscountPercent", body.weeklyDiscountPercent, { min: 0, max: 100 }) ||
    setOptionalCategoryNumber(category, "fortnightDiscountPercent", body.fortnightDiscountPercent, {
      min: 0,
      max: 90,
    }) ||
    setOptionalCategoryNumber(category, "monthlyRate", body.monthlyRate, { min: 0 });

  if (numberError) {
    return res.status(400).json({ success: false, message: numberError });
  }

  if (body.minNights !== undefined) {
    if (body.minNights === null || body.minNights === "") {
      category.minNights = null;
    } else {
      const parsedMin = parseNumber(body.minNights, "minNights", { min: 1, integer: true });
      if (parsedMin.error) {
        return res.status(400).json({ success: false, message: parsedMin.error });
      }
      category.minNights = parsedMin.value;
    }
  }

  // 3. Check monotonic pricing against the property config
  let propertyDoc = null;
  if (category.property) {
    propertyDoc = await propertySchema.findById(category.property).lean();
  }
  if (!propertyDoc) {
    propertyDoc = await getOrInitProperty();
  }

  try {
    assertPricingMonotonic(category, propertyDoc);
  } catch (err) {
    return res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }

  // 4. Upload any new images and clean up removed ones
  const uploadedUrls = [];
  if (req.files && req.files.length > 0) {
    for (const file of req.files) {
      const url = await uploadCloudinary({
        mimetype: file.mimetype,
        imgBuffer: file.buffer,
      });
      uploadedUrls.push(url);
    }
  }

  const shouldReplace = parseBoolean(body.replaceImages) === true;
  if (body.images !== undefined || uploadedUrls.length > 0) {
    let nextImages = [];
    if (body.images !== undefined) {
      const bodyImageList = parseStringArray(body.images) || [];
      nextImages = [...bodyImageList, ...uploadedUrls];
    } else if (shouldReplace) {
      nextImages = uploadedUrls;
    } else {
      const existingImages = category.images || [];
      nextImages = [...existingImages, ...uploadedUrls];
    }

    const removedUrls = (category.images || []).filter((oldUrl) => !nextImages.includes(oldUrl));
    for (const oldUrl of removedUrls) {
      try {
        await destroyFromCloudinary(oldUrl);
      } catch (err) {
        console.error("Category image cleanup error:", err.message);
      }
    }

    category.images = nextImages;
  }

  await category.save();

  return res.status(200).json({
    success: true,
    message: "Category updated successfully",
    category,
  });
});

module.exports = { updateCategory };
