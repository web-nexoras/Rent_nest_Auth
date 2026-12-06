const propertySchema = require("../../models/propertySchema");
const { ensureDefaultProperty } = require("../units/seedService");

const LONG_TERM_CACHE_TTL_MS = 5000;
let cachedLongTermEnabled = null;
let cachedLongTermAt = 0;

const invalidateLongTermRentalCache = () => {
  cachedLongTermEnabled = null;
  cachedLongTermAt = 0;
};

const getOrInitProperty = async () => {
  let property = await propertySchema.findOne({}).sort({ createdAt: 1 });
  if (!property) {
    property = await ensureDefaultProperty();
  }
  return property;
};

const isLongTermRentalEnabled = async (property = null) => {
  if (property && typeof property === "object") {
    return property.modules?.longTermRental !== false;
  }

  const now = Date.now();
  if (cachedLongTermEnabled !== null && now - cachedLongTermAt < LONG_TERM_CACHE_TTL_MS) {
    return cachedLongTermEnabled;
  }

  const prop = await getOrInitProperty();
  const enabled = prop?.modules?.longTermRental !== false;
  cachedLongTermEnabled = enabled;
  cachedLongTermAt = Date.now();
  return enabled;
};

module.exports = {
  getOrInitProperty,
  isLongTermRentalEnabled,
  invalidateLongTermRentalCache,
};
