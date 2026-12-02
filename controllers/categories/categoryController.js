const mongoose = require("mongoose");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { ensureDefaultProperty } = require("../../helpers/units/seedService");
const {
  uploadCloudinary,
  destroyFromCloudinary,
} = require("../../helpers/cloudinary/cloudinaryUtils");
const { parseNumber } = require("../../helpers/numbers");

const toSlug = (text = "") =>
  String(text)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const parseStringArray = (val) => {
  if (val === undefined) return undefined;
  if (Array.isArray(val)) return val.map((item) => String(item).trim()).filter(Boolean);
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      // Fallback to comma-separated string
    }
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
};

const parseBoolean = (val) => {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return undefined;
};

// Public: list active categories without internal tier field
const getPublicCategories = asyncHandler(async (req, res) => {
  const categories = await categorySchema
    .find({ isActive: true })
    .select("-tier")
    .sort({ nightlyRate: 1, createdAt: 1 })
    .lean();

  const unitStats = await unitSchema.aggregate([
    { $match: { category: { $ne: null } } },
    {
      $group: {
        _id: "$category",
        totalUnits: { $sum: 1 },
        bookableUnits: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ["$isBookable", true] }, { $eq: ["$assignedTenant", null] }] },
              1,
              0,
            ],
          },
        },
        minNightlyPremium: { $min: "$nightlyPremium" },
      },
    },
  ]);

  const statsMap = new Map(unitStats.map((item) => [String(item._id), item]));

  const enriched = categories.map((cat) => {
    const stat = statsMap.get(String(cat._id));
    return {
      ...cat,
      totalUnits: stat?.totalUnits || 0,
      bookableUnits: stat?.bookableUnits || 0,
      startingNightlyRate: cat.nightlyRate + (stat?.minNightlyPremium || 0),
    };
  });

  return res.status(200).json({
    success: true,
    count: enriched.length,
    categories: enriched,
  });
});

// Public: get single active category by slug with unit overview (no internal tier)
const getPublicCategoryBySlug = asyncHandler(async (req, res) => {
  const slug = String(req.params.slug || "").trim().toLowerCase();
  const category = await categorySchema
    .findOne({ slug, isActive: true })
    .select("-tier")
    .lean();

  if (!category) {
    return res.status(404).json({
      success: false,
      message: "Category not found",
    });
  }

  const units = await unitSchema
    .find({ category: category._id, isBookable: true, assignedTenant: null })
    .select("unitNumber floor floorLevel view nightlyPremium sizeSqft bedrooms images")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .lean();

  return res.status(200).json({
    success: true,
    category: {
      ...category,
      bookableUnits: units.length,
      units: units.map((u) => ({
        ...u,
        effectiveNightlyRate: category.nightlyRate + Number(u.nightlyPremium || 0),
      })),
    },
  });
});

// Admin: list all categories (including tier and inactive)
const getAllCategories = asyncHandler(async (req, res) => {
  const categories = await categorySchema
    .find({})
    .populate("property", "name slug currency")
    .sort({ createdAt: 1 })
    .lean();

  const unitCounts = await unitSchema.aggregate([
    { $match: { category: { $ne: null } } },
    { $group: { _id: "$category", totalUnits: { $sum: 1 } } },
  ]);
  const countMap = new Map(unitCounts.map((c) => [String(c._id), c.totalUnits]));

  return res.status(200).json({
    success: true,
    count: categories.length,
    categories: categories.map((cat) => ({
      ...cat,
      totalUnits: countMap.get(String(cat._id)) || 0,
    })),
  });
});

// Admin: get single category by ID
const getCategoryById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const category = await categorySchema.findById(id).populate("property", "name slug currency");
  if (!category) {
    return res.status(404).json({ success: false, message: "Category not found" });
  }

  return res.status(200).json({ success: true, category });
});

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
    monthlyRate,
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

  let propertyId = property;
  if (propertyId) {
    if (!mongoose.isValidObjectId(propertyId)) {
      return res.status(400).json({ success: false, message: "Invalid property ID" });
    }
  } else {
    const defaultProp = await ensureDefaultProperty();
    propertyId = defaultProp._id;
  }

  const requiredNums = [
    ["sizeSqft", sizeSqft, { required: true, min: 0 }],
    ["bedrooms", bedrooms, { required: true, min: 0, integer: true }],
    ["maxGuests", maxGuests, { required: true, min: 1, integer: true }],
    ["nightlyRate", nightlyRate, { required: true, min: 0 }],
    ["monthlyRate", monthlyRate, { required: true, min: 0 }],
    ["bathrooms", bathrooms, { min: 1, integer: true }],
    ["weeklyDiscountPercent", weeklyDiscountPercent, { min: 0, max: 100 }],
  ];

  const parsedNums = {};
  for (const [key, raw, opts] of requiredNums) {
    const resNum = parseNumber(raw, key, opts);
    if (resNum.error) {
      return res.status(400).json({ success: false, message: resNum.error });
    }
    parsedNums[key] = resNum.value;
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
    monthlyRate: parsedNums.monthlyRate,
    isActive: activeFlag !== undefined ? activeFlag : true,
  });

  return res.status(201).json({
    success: true,
    message: "Category created successfully",
    category,
  });
});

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
    monthlyRate,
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

// Admin: delete category (if no units reference it)
const deleteCategory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const category = await categorySchema.findById(id);
  if (!category) {
    return res.status(404).json({ success: false, message: "Category not found" });
  }

  const attachedUnits = await unitSchema.countDocuments({ category: id });
  if (attachedUnits > 0) {
    return res.status(409).json({
      success: false,
      message: `Cannot delete category with ${attachedUnits} assigned unit(s). Reassign units or mark category inactive.`,
    });
  }

  for (const img of category.images || []) {
    try {
      await destroyFromCloudinary(img);
    } catch (err) {
      console.error("Category image delete error:", err.message);
    }
  }

  await category.deleteOne();

  return res.status(200).json({
    success: true,
    message: "Category deleted successfully",
  });
});

module.exports = {
  getPublicCategories,
  getPublicCategoryBySlug,
  getAllCategories,
  getCategoryById,
  createCategory,
  updateCategory,
  deleteCategory,
};
