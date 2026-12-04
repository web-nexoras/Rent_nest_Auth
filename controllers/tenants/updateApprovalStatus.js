const mongoose = require("mongoose");
const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getCurrentMonth } = require("../../helpers/month");
const { invalidateCache } = require("../../middlewares/redisCache");

const updateApprovalStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { approvalStatus, unitId } = req.body;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid user ID",
    });
  }

  if (!["approved", "rejected"].includes(approvalStatus)) {
    return res.status(400).json({
      success: false,
      message: "approvalStatus must be 'approved' or 'rejected'",
    });
  }

  const tenant = await authSchema.findById(id);

  if (!tenant) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  if (tenant.role !== "tenant") {
    return res.status(400).json({
      success: false,
      message: "Only tenant accounts can be approved or rejected",
    });
  }

  if (tenant.approvalStatus !== "pending") {
    return res.status(400).json({
      success: false,
      message: `This user is already ${tenant.approvalStatus}`,
    });
  }

  if (approvalStatus === "rejected") {
    tenant.approvalStatus = "rejected";
    await tenant.save();
    await invalidateCache("admin", "tenants", "tenant");

    return res.status(200).json({
      success: true,
      message: "Tenant rejected",
      tenant,
    });
  }

  tenant.approvalStatus = "approved";

  if (!unitId) {
    await tenant.save();
    await invalidateCache("admin", "tenants", "tenant");
    return res.status(200).json({
      success: true,
      message: "User approved successfully.",
      tenant,
    });
  }

  if (!mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({
      success: false,
      message: "unitId must be a valid unit id",
    });
  }

  const unit = await unitSchema.findById(unitId);

  if (!unit) {
    return res.status(404).json({
      success: false,
      message: "Unit not found",
    });
  }

  if (unit.assignedTenant) {
    return res.status(409).json({
      success: false,
      message: "This unit already has a tenant assigned",
    });
  }

  if (tenant.assignedUnit) {
    return res.status(409).json({
      success: false,
      message: "Tenant is already assigned to a unit",
    });
  }

  tenant.assignedUnit = unit._id;
  unit.assignedTenant = tenant._id;
  unit.assignedMonth = getCurrentMonth();

  await unit.save();
  await tenant.save();
  await invalidateCache("admin", "tenants", "units", "tenant", "public");

  return res.status(200).json({
    success: true,
    message: "Tenant approved and unit assigned successfully",
    tenant,
    unit,
  });
});

module.exports = { updateApprovalStatus };
