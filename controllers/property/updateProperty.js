const categorySchema = require("../../models/categorySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  getOrInitProperty,
  invalidatePropertyCache,
} = require("../../helpers/property/propertyService");
const { parseNumber } = require("../../helpers/numbers");
const { assertPricingMonotonic } = require("../../helpers/booking/pricing");
const { invalidateCache } = require("../../middlewares/redisCache");

// Helper: parse and assign a numeric field only if the client sent it
function setOptionalNumber(target, fieldName, rawValue, rules) {
  if (rawValue === undefined) {
    return null;
  }
  const result = parseNumber(rawValue, fieldName, rules);
  if (result.error) {
    return result.error;
  }
  target[fieldName] = result.value;
  return null;
}

const updateProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  const body = req.body || {};

  // 1. Validate and update basic text settings
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return res.status(400).json({ success: false, message: "Property name cannot be empty" });
    }
    property.name = body.name.trim();
  }

  if (body.currency !== undefined) {
    property.currency = String(body.currency).trim().toUpperCase();
  }
  if (body.timezone !== undefined) {
    property.timezone = String(body.timezone).trim();
  }
  if (body.checkInTime !== undefined) {
    property.checkInTime = String(body.checkInTime).trim();
  }
  if (body.checkOutTime !== undefined) {
    property.checkOutTime = String(body.checkOutTime).trim();
  }
  if (body.cancellationPolicy !== undefined) {
    property.cancellationPolicy = String(body.cancellationPolicy).trim();
  }

  if (body.approvalMode !== undefined) {
    if (body.approvalMode !== "manual" && body.approvalMode !== "instant") {
      return res.status(400).json({
        success: false,
        message: "approvalMode must be 'manual' or 'instant'",
      });
    }
    property.approvalMode = body.approvalMode;
  }

  // 2. Validate numeric fee, stay-limit, and discount threshold fields
  const numberError =
    setOptionalNumber(property, "taxPercent", body.taxPercent, { min: 0, max: 100 }) ||
    setOptionalNumber(property, "serviceChargePercent", body.serviceChargePercent, { min: 0, max: 100 }) ||
    setOptionalNumber(property, "cleaningFee", body.cleaningFee, { min: 0 }) ||
    setOptionalNumber(property, "pendingHoldHours", body.pendingHoldHours, { min: 1, integer: true }) ||
    setOptionalNumber(property, "approvedHoldHours", body.approvedHoldHours, { min: 1, integer: true }) ||
    setOptionalNumber(property, "paymentHoldMinutes", body.paymentHoldMinutes, { min: 5, max: 1440, integer: true }) ||
    setOptionalNumber(property, "minNights", body.minNights, { min: 1, integer: true }) ||
    setOptionalNumber(property, "maxNights", body.maxNights, { min: 1, integer: true }) ||
    setOptionalNumber(property, "weeklyThresholdNights", body.weeklyThresholdNights, { min: 2, integer: true }) ||
    setOptionalNumber(property, "fortnightThresholdNights", body.fortnightThresholdNights, { min: 3, integer: true }) ||
    setOptionalNumber(property, "monthlyThresholdNights", body.monthlyThresholdNights, { min: 7, integer: true });

  if (numberError) {
    return res.status(400).json({ success: false, message: numberError });
  }

  if (property.minNights > property.maxNights) {
    return res.status(400).json({
      success: false,
      message: "minNights cannot exceed maxNights",
    });
  }

  const weeklyThreshold = Number(property.weeklyThresholdNights || 7);
  const fortnightThreshold = Number(property.fortnightThresholdNights || 15);
  const monthlyThreshold = Number(property.monthlyThresholdNights || 30);

  if (weeklyThreshold >= fortnightThreshold || fortnightThreshold >= monthlyThreshold) {
    return res.status(400).json({
      success: false,
      message:
        "Threshold nights must satisfy weeklyThresholdNights < fortnightThresholdNights < monthlyThresholdNights",
    });
  }

  // 3. Validate module switches
  if (body.modules !== undefined) {
    if (!body.modules || typeof body.modules !== "object" || Array.isArray(body.modules)) {
      return res.status(400).json({ success: false, message: "modules must be an object" });
    }
    if (!property.modules) {
      property.modules = {};
    }
    if (body.modules.longTermRental !== undefined) {
      if (typeof body.modules.longTermRental !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "modules.longTermRental must be a boolean",
        });
      }
      property.modules.longTermRental = body.modules.longTermRental;
    }
  }

  // 4. Validate payment mode settings
  if (body.payments !== undefined) {
    if (!body.payments || typeof body.payments !== "object" || Array.isArray(body.payments)) {
      return res.status(400).json({ success: false, message: "payments must be an object" });
    }
    if (!property.payments) {
      property.payments = {};
    }
    if (body.payments.onlineEnabled !== undefined) {
      if (typeof body.payments.onlineEnabled !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "payments.onlineEnabled must be a boolean",
        });
      }
      property.payments.onlineEnabled = body.payments.onlineEnabled;
    }
    if (body.payments.offlineInstructions !== undefined) {
      property.payments.offlineInstructions = String(body.payments.offlineInstructions || "").trim();
    }
  }

  // 5. Make sure all existing categories remain valid under the new property fees and thresholds
  const categories = await categorySchema.find({}).lean();
  for (const cat of categories) {
    try {
      assertPricingMonotonic(cat, property);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, message: err.message });
    }
  }

  // 6. Update optional contact details
  if (body.contact && typeof body.contact === "object" && !Array.isArray(body.contact)) {
    if (!property.contact) {
      property.contact = {};
    }
    if (body.contact.email !== undefined) property.contact.email = String(body.contact.email).trim();
    if (body.contact.phone !== undefined) property.contact.phone = String(body.contact.phone).trim();
    if (body.contact.whatsapp !== undefined) property.contact.whatsapp = String(body.contact.whatsapp).trim();
    if (body.contact.address !== undefined) property.contact.address = String(body.contact.address).trim();
    if (body.contact.city !== undefined) property.contact.city = String(body.contact.city).trim();
    if (body.contact.country !== undefined) property.contact.country = String(body.contact.country).trim();
  }

  await property.save();
  invalidatePropertyCache();
  await invalidateCache("admin", "public");

  return res.status(200).json({
    success: true,
    message: "Property settings updated successfully",
    property,
  });
});

module.exports = { updateProperty };
