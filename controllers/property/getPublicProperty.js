const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { isDemoModeEnabled } = require("../../helpers/sslcommerz/sslCommerzService");

const getPublicProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  return res.status(200).json({
    success: true,
    demoMode: isDemoModeEnabled(),
    property: {
      _id: property._id,
      name: property.name,
      slug: property.slug,
      currency: property.currency,
      timezone: property.timezone,
      checkInTime: property.checkInTime,
      checkOutTime: property.checkOutTime,
      taxPercent: property.taxPercent,
      serviceChargePercent: property.serviceChargePercent,
      cleaningFee: property.cleaningFee,
      approvalMode: property.approvalMode,
      minNights: property.minNights,
      maxNights: property.maxNights,
      weeklyThresholdNights: property.weeklyThresholdNights,
      monthlyThresholdNights: property.monthlyThresholdNights,
      cancellationPolicy: property.cancellationPolicy,
      contact: property.contact,
    },
  });
});

module.exports = { getPublicProperty };
