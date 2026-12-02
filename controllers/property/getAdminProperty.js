const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");

const getAdminProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  return res.status(200).json({
    success: true,
    property,
  });
});

module.exports = { getAdminProperty };
