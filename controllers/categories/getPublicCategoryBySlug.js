const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");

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
      fortnightDiscountPercent: category.fortnightDiscountPercent ?? 0,
      minNights: category.minNights ?? null,
      bookableUnits: units.length,
      units: units.map((u) => ({
        ...u,
        effectiveNightlyRate: category.nightlyRate + Number(u.nightlyPremium || 0),
      })),
    },
  });
});

module.exports = { getPublicCategoryBySlug };
