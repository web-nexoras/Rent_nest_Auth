const { asyncHandler } = require("../../middlewares/asyncHandler");

// Demo building seeding is disabled in production; owner supplies real inventory via setup:property or admin UI
const seedBuildingUnits = asyncHandler(async (req, res) => {
  return res.status(410).json({
    success: false,
    message:
      "Automatic demo unit seeding has been removed. Supply real property, category, and unit data using setup:property or the admin dashboard.",
  });
});

module.exports = { seedBuildingUnits };
