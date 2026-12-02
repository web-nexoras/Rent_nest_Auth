const { asyncHandler } = require("../../middlewares/asyncHandler");
const propertySchema = require("../../models/propertySchema");
const { ensureDefaultProperty } = require("../../helpers/units/seedService");
const { parseNumber } = require("../../helpers/numbers");

const getOrInitProperty = async () => {
  let property = await propertySchema.findOne({}).sort({ createdAt: 1 });
  if (!property) {
    property = await ensureDefaultProperty();
  }
  return property;
};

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
      minNights: property.minNights,
      maxNights: property.maxNights,
      weeklyThresholdNights: property.weeklyThresholdNights,
      monthlyThresholdNights: property.monthlyThresholdNights,
      cancellationPolicy: property.cancellationPolicy,
      contact: property.contact,
    },
  });
});

const getAdminProperty = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  return res.status(200).json({
    success: true,
    property,
  });
});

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
    minNights,
    maxNights,
    weeklyThresholdNights,
    monthlyThresholdNights,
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
    ["minNights", minNights, { min: 1, integer: true }],
    ["maxNights", maxNights, { min: 1, integer: true }],
    ["weeklyThresholdNights", weeklyThresholdNights, { min: 2, integer: true }],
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

  return res.status(200).json({
    success: true,
    message: "Property settings updated successfully",
    property,
  });
});

module.exports = {
  getOrInitProperty,
  getPublicProperty,
  getAdminProperty,
  updateProperty,
};
