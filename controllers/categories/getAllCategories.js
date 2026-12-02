const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");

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

module.exports = { getAllCategories };
