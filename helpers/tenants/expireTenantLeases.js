const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const { invalidateCache } = require("../../middlewares/redisCache");
const { isLongTermRentalEnabled } = require("../property/propertyService");

const expireTenantLeases = async (now = new Date()) => {
  if (!(await isLongTermRentalEnabled())) {
    return { checked: 0, released: 0, skipped: true };
  }
  // Give pre-expiry-field assignments one normal renewal window after rollout.
  await authSchema.updateMany(
    { role: "tenant", assignedUnit: { $ne: null }, leaseExpiresAt: null },
    { $set: { leaseExpiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) } },
  );
  const expired = await authSchema.find({
    role: "tenant",
    isActive: true,
    approvalStatus: "approved",
    assignedUnit: { $ne: null },
    leaseExpiresAt: { $lte: now, $ne: null },
  }).select("_id assignedUnit leaseExpiresAt").lean();

  let released = 0;
  for (const tenant of expired) {
    const unitId = tenant.assignedUnit;
    const result = await authSchema.updateOne(
      { _id: tenant._id, assignedUnit: unitId, leaseExpiresAt: { $lte: now } },
      { $set: { assignedUnit: null, leaseExpiresAt: null } },
    );
    if (!result.modifiedCount) continue;
    await unitSchema.updateOne(
      { _id: unitId, assignedTenant: tenant._id },
      { $set: { assignedTenant: null, assignedMonth: null, status: "vacant" } },
    );
    released += 1;
  }

  if (released) await invalidateCache("admin", "units", "tenants", "tenant", "payments", "public");
  return { checked: expired.length, released };
};

module.exports = { expireTenantLeases };
