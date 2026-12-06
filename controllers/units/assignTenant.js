const { asyncHandler } = require("../../middlewares/asyncHandler");
const unitSchema = require("../../models/unitSchema");
const authSchema = require("../../models/authSchema");
const mongoose = require("mongoose");
const { getCurrentMonth } = require("../../helpers/month");
const { invalidateCache } = require("../../middlewares/redisCache");
const { checkFutureBookingConflict } = require("../../helpers/units/unitNightConflict");

const assignTenant = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { tenantId } = req.body;

  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(tenantId)) {
    return res.status(400).json({
      success: false,
      message: "A valid unit ID and tenant ID are required",
    });
  }

  const unit = await unitSchema.findById(id);

  if (!unit) {
    return res.status(404).json({
      success: false,
      message: "Unit not found",
    });
  }

  const tenant = await authSchema.findById(tenantId);

  if (!tenant) {
    return res.status(404).json({
      success: false,
      message: "Tenant not found",
    });
  }

  if (tenant.role !== "tenant") {
    return res.status(400).json({
      success: false,
      message: "Selected user is not a tenant",
    });
  }

  if (!tenant.isVerified) {
    return res.status(400).json({
      success: false,
      message: "Tenant email is not verified",
    });
  }

  if (!tenant.isActive) {
    return res.status(400).json({
      success: false,
      message: "Tenant account is inactive",
    });
  }

  if (tenant.approvalStatus !== "approved") {
    return res.status(400).json({
      success: false,
      message: "Tenant is not approved",
    });
  }

  if (tenant.assignedUnit) {
    return res.status(400).json({
      success: false,
      message: "Tenant is already assigned to another unit",
    });
  }

  // B9: refuse to permanently assign if the unit has future short-stay
  // bookings by other people (UnitNight records).
  const conflict = await checkFutureBookingConflict(unit._id, tenant._id, tenant.email);
  if (conflict.conflict) {
    return res.status(409).json({
      success: false,
      message: conflict.reason,
    });
  }

  // B8: atomically claim the unit only while it is still vacant
  // (assignedTenant: null). If another request took it first, findOneAndUpdate
  // matches nothing and we refuse instead of double-assigning.
  const assignedMonth = getCurrentMonth();
  const claimed = await unitSchema.findOneAndUpdate(
    { _id: unit._id, assignedTenant: null },
    {
      assignedTenant: tenant._id,
      assignedMonth,
      status: "occupied",
    },
    { returnDocument: "after" },
  );

  if (!claimed) {
    return res.status(409).json({
      success: false,
      message: `Unit ${unit.unitNumber} is already occupied`,
    });
  }

  tenant.assignedUnit = unit._id;
  tenant.leaseExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  try {
    await tenant.save();
  } catch (err) {
    // B8: roll back the unit claim if saving the tenant fails.
    await unitSchema.findByIdAndUpdate(unit._id, {
      assignedTenant: null,
      assignedMonth: null,
      status: "vacant",
    });
    throw err;
  }

  await invalidateCache("admin", "units", "tenants", "tenant", "public");

  const populated = await authSchema
    .findById(tenant._id)
    .populate("assignedUnit", "unitNumber floor rentAmount assignedMonth");

  return res.status(200).json({
    success: true,
    message: "Tenant assigned successfully",
    tenant: populated,
    unit: claimed,
  });
});

module.exports = { assignTenant };
