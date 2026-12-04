const mongoose = require("mongoose");
const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const paymentSchema = require("../../models/paymentSchema");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { invalidateCache } = require("../../middlewares/redisCache");

const removeTenant = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid user ID",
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
      message: "Only tenant accounts can be removed this way",
    });
  }

  const tenantName = tenant.name;

  // Release the assigned unit so it becomes vacant again.
  if (tenant.assignedUnit) {
    const unit = await unitSchema.findById(tenant.assignedUnit);
    if (unit) {
      unit.assignedTenant = null;
      unit.assignedMonth = null;
      await unit.save();
    }
  }

  // B10: Keep payments as history, but snapshot the tenant name so the record
  // stays meaningful after the account is deleted.
  await paymentSchema.updateMany(
    { tenant: tenant._id },
    { $set: { tenantNameSnapshot: tenantName } },
  );

  // B10: Clear the tenant reference on their bookings so they are not orphaned
  // to a deleted user (guest bookings keep their guest details).
  await bookingSchema.updateMany({ user: tenant._id }, { $set: { user: null } });

  await tenant.deleteOne();
  await invalidateCache("admin", "tenants", "units", "payments");

  return res.status(200).json({
    success: true,
    message: "Tenant removed successfully",
  });
});

module.exports = { removeTenant };
