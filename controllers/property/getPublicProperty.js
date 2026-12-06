const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");

const getPublicProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  return res.status(200).json({
    success: true,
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
      paymentHoldMinutes: property.paymentHoldMinutes ?? 30,
      minNights: property.minNights,
      maxNights: property.maxNights,
      weeklyThresholdNights: property.weeklyThresholdNights,
      fortnightThresholdNights: property.fortnightThresholdNights ?? 15,
      monthlyThresholdNights: property.monthlyThresholdNights,
      modules: {
        longTermRental: property.modules?.longTermRental !== false,
      },
      payments: {
        onlineEnabled: Boolean(property.payments?.onlineEnabled),
        offlineInstructions: property.payments?.offlineInstructions || "",
      },
      cancellationPolicy: property.cancellationPolicy,
      contact: property.contact,
    },
  });
});

module.exports = { getPublicProperty };
