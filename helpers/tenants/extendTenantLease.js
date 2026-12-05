const authSchema = require("../../models/authSchema");

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const extendTenantLease = async (tenantId, unitId) => {
  const tenant = await authSchema.findOne({
    _id: tenantId,
    assignedUnit: unitId,
    approvalStatus: "approved",
    isActive: true,
  }).select("leaseExpiresAt");

  if (!tenant) return null;
  const base = Math.max(Date.now(), tenant.leaseExpiresAt?.getTime() || 0);
  tenant.leaseExpiresAt = new Date(base + THIRTY_DAYS_MS);
  await tenant.save();
  return tenant.leaseExpiresAt;
};

module.exports = { extendTenantLease, THIRTY_DAYS_MS };
