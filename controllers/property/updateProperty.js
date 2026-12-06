const categorySchema = require("../../models/categorySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  getOrInitProperty,
  invalidateLongTermRentalCache,
} = require("../../helpers/property/propertyService");
const { parseNumber } = require("../../helpers/numbers");
const { assertPricingMonotonic } = require("../../helpers/booking/pricing");
const { invalidateCache } = require("../../middlewares/redisCache");

const updateProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  const {
    name,
    currency,
    timezone,
    checkInTime,
    checkOutTime,
    taxPercent,
    serviceChargePercent,
    cleaningFee,
    approvalMode,
    pendingHoldHours,
    approvedHoldHours,
    paymentHoldMinutes,
    minNights,
    maxNights,
    weeklyThresholdNights,
    fortnightThresholdNights,
    monthlyThresholdNights,
    modules,
    cancellationPolicy,
    contact,
  } = req.body || {};

  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ success: false, message: "Property name cannot be empty" });
    }
    property.name = name.trim();
  }
  if (currency !== undefined) property.currency = String(currency).trim().toUpperCase();
  if (timezone !== undefined) property.timezone = String(timezone).trim();
  if (checkInTime !== undefined) property.checkInTime = String(checkInTime).trim();
  if (checkOutTime !== undefined) property.checkOutTime = String(checkOutTime).trim();
  if (cancellationPolicy !== undefined) property.cancellationPolicy = String(cancellationPolicy).trim();

  if (approvalMode !== undefined) {
    if (!["manual", "instant"].includes(approvalMode)) {
      return res.status(400).json({
        success: false,
        message: "approvalMode must be 'manual' or 'instant'",
      });
    }
    property.approvalMode = approvalMode;
  }

  const numericSpecs = [
    ["taxPercent", taxPercent, { min: 0, max: 100 }],
    ["serviceChargePercent", serviceChargePercent, { min: 0, max: 100 }],
    ["cleaningFee", cleaningFee, { min: 0 }],
    ["pendingHoldHours", pendingHoldHours, { min: 1, integer: true }],
    ["approvedHoldHours", approvedHoldHours, { min: 1, integer: true }],
    ["paymentHoldMinutes", paymentHoldMinutes, { min: 5, max: 1440, integer: true }],
    ["minNights", minNights, { min: 1, integer: true }],
    ["maxNights", maxNights, { min: 1, integer: true }],
    ["weeklyThresholdNights", weeklyThresholdNights, { min: 2, integer: true }],
    ["fortnightThresholdNights", fortnightThresholdNights, { min: 3, integer: true }],
    ["monthlyThresholdNights", monthlyThresholdNights, { min: 7, integer: true }],
  ];

  for (const [field, raw, opts] of numericSpecs) {
    if (raw === undefined) continue;
    const parsed = parseNumber(raw, field, opts);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }
    property[field] = parsed.value;
  }

  if (property.minNights > property.maxNights) {
    return res.status(400).json({
      success: false,
      message: "minNights cannot exceed maxNights",
    });
  }

  const wThresh = Number(property.weeklyThresholdNights ?? 7);
  const fThresh = Number(property.fortnightThresholdNights ?? 15);
  const mThresh = Number(property.monthlyThresholdNights ?? 30);
  if (!(wThresh < fThresh && fThresh < mThresh)) {
    return res.status(400).json({
      success: false,
      message:
        "Threshold nights must satisfy weeklyThresholdNights < fortnightThresholdNights < monthlyThresholdNights",
    });
  }

  if (modules !== undefined) {
    if (!modules || typeof modules !== "object" || Array.isArray(modules)) {
      return res.status(400).json({ success: false, message: "modules must be an object" });
    }
    if (modules.longTermRental !== undefined) {
      if (typeof modules.longTermRental !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "modules.longTermRental must be a boolean",
        });
      }
      property.modules = {
        ...(property.modules?.toObject ? property.modules.toObject() : property.modules),
        longTermRental: modules.longTermRental,
      };
    }
  }

  // Ensure every existing category stays monotonic under the candidate property thresholds and fees
  const categories = await categorySchema.find({}).lean();
  for (const cat of categories) {
    try {
      assertPricingMonotonic(cat, property);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, message: err.message });
    }
  }

  if (contact && typeof contact === "object") {
    property.contact = {
      ...(property.contact?.toObject ? property.contact.toObject() : property.contact),
      ...(contact.email !== undefined ? { email: String(contact.email).trim() } : {}),
      ...(contact.phone !== undefined ? { phone: String(contact.phone).trim() } : {}),
      ...(contact.whatsapp !== undefined ? { whatsapp: String(contact.whatsapp).trim() } : {}),
      ...(contact.address !== undefined ? { address: String(contact.address).trim() } : {}),
      ...(contact.city !== undefined ? { city: String(contact.city).trim() } : {}),
      ...(contact.country !== undefined ? { country: String(contact.country).trim() } : {}),
    };
  }

  await property.save();
  invalidateLongTermRentalCache();
  await invalidateCache("admin", "public");

  return res.status(200).json({
    success: true,
    message: "Property settings updated successfully",
    property,
  });
});

module.exports = { updateProperty };
