const { asyncHandler } = require("../../middlewares/asyncHandler");
const { seedDemoData } = require("../../helpers/units/seedService");
const { invalidateCache } = require("../../middlewares/redisCache");

// Seed the default property, 4 categories, and 48 building units (A-101 to L-1204)
const seedBuildingUnits = asyncHandler(async (req, res) => {
  const result = await seedDemoData();

  await invalidateCache("admin", "units", "public", "categories", "property");

  return res.status(201).json({
    success: true,
    message:
      result.createdCount > 0 || result.updatedCount > 0
        ? `Seeded demo property, ${result.categories.length} categories, ${result.createdCount} new units and ${result.updatedCount} upgraded units (Total: ${result.totalUnits})`
        : "All 48 standard building units (Floors A–L) and 4 categories are already initialized",
    createdCount: result.createdCount,
    updatedCount: result.updatedCount,
    totalUnits: result.totalUnits,
    categoriesCount: result.categories.length,
  });
});

module.exports = { seedBuildingUnits };
