const mongoose = require("mongoose");
const propertySchema = require("../../models/propertySchema");

const CACHE_TTL_MS = 5000;
let cachedLongTermEnabled = null;
let cachedLongTermAt = 0;
let cachedContactInfo = null;
let cachedContactAt = 0;

const invalidateLongTermRentalCache = () => {
  cachedLongTermEnabled = null;
  cachedLongTermAt = 0;
};

const invalidatePropertyCache = () => {
  invalidateLongTermRentalCache();
  cachedContactInfo = null;
  cachedContactAt = 0;
};

const getOrInitProperty = async () => {
  let property = await propertySchema.findOne({}).sort({ createdAt: 1 });
  if (!property) {
    property = await propertySchema.findOneAndUpdate(
      { slug: "primary-property" },
      { $setOnInsert: { slug: "primary-property" } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
  }
  return property;
};

const isLongTermRentalEnabled = async (property = null) => {
  if (property && typeof property === "object") {
    return property.modules?.longTermRental !== false;
  }

  const now = Date.now();
  if (cachedLongTermEnabled !== null && now - cachedLongTermAt < CACHE_TTL_MS) {
    return cachedLongTermEnabled;
  }

  // Read-only lookup so checks at boot or cron startup never auto-create a blank Property doc.
  const prop = await propertySchema.findOne({}).sort({ createdAt: 1 }).select("modules").lean();
  const enabled = prop ? prop.modules?.longTermRental !== false : true;
  cachedLongTermEnabled = enabled;
  cachedLongTermAt = Date.now();
  return enabled;
};

const extractContactPayload = (prop) => ({
  name: String(prop?.name || "").trim(),
  contact: {
    email: String(prop?.contact?.email || "").trim(),
    phone: String(prop?.contact?.phone || "").trim(),
    whatsapp: String(prop?.contact?.whatsapp || "").trim(),
    address: String(prop?.contact?.address || "").trim(),
    city: String(prop?.contact?.city || "").trim(),
    country: String(prop?.contact?.country || "").trim(),
  },
});

const getCachedPropertyContact = async () => {
  const now = Date.now();
  if (cachedContactInfo && now - cachedContactAt < CACHE_TTL_MS) {
    return cachedContactInfo;
  }

  // Never block standalone email helper unit tests that run without a MongoDB connection
  if (mongoose.connection?.readyState !== 1) {
    return extractContactPayload(null);
  }

  const prop = await propertySchema
    .findOne({})
    .sort({ createdAt: 1 })
    .select("name contact")
    .lean();

  const payload = extractContactPayload(prop);
  cachedContactInfo = payload;
  cachedContactAt = Date.now();
  return payload;
};

module.exports = {
  getOrInitProperty,
  isLongTermRentalEnabled,
  invalidateLongTermRentalCache,
  invalidatePropertyCache,
  getCachedPropertyContact,
};
