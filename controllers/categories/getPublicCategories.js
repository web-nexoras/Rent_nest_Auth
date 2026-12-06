const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");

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
      fortnightDiscountPercent: cat.fortnightDiscountPercent ?? 0,
      minNights: cat.minNights ?? null,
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

module.exports = { getPublicCategories };
