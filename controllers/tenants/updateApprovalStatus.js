const mongoose = require("mongoose");
const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getCurrentMonth } = require("../../helpers/month");
const { invalidateCache } = require("../../middlewares/redisCache");
const { checkFutureBookingConflict } = require("../../helpers/units/unitNightConflict");

// Non-live booking statuses: these are never a valid "selected unit" to claim.
const NON_LIVE_BOOKING_STATUSES = ["rejected", "cancelled", "expired"];

// Attempt to atomically claim a vacant unit for the tenant. Returns the claimed
// unit document, or null if the unit is missing, already occupied, or deleted.
const claimUnitAtomically = async (unitId, tenantId, assignedMonth) => {
  if (!mongoose.isValidObjectId(unitId)) return null;
  return unitSchema.findOneAndUpdate(
    { _id: unitId, assignedTenant: null },
    {
      assignedTenant: tenantId,
      assignedMonth,
      status: "occupied",
    },
    { returnDocument: "after" },
  );
};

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

  // Approve the user regardless of whether a unit can be assigned.
  tenant.approvalStatus = "approved";
  tenant.isVerified = true;

  const assignedMonth = getCurrentMonth();
  let unitAssigned = false;
  let assignedUnit = null;
  let unitMessage = "";

  const claimAndAttach = async (targetUnitId) => {
    // B9: skip auto-assign when the unit has future short-stay bookings by
    // other people (UnitNight records), and warn the admin.
    const conflict = await checkFutureBookingConflict(targetUnitId, tenant._id, tenant.email);
    if (conflict.conflict) {
      unitMessage = conflict.reason;
      return;
    }

    const claimed = await claimUnitAtomically(targetUnitId, tenant._id, assignedMonth);
    if (claimed) {
      unitAssigned = true;
      assignedUnit = claimed;
      tenant.assignedUnit = claimed._id;
      tenant.leaseExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      return;
    }
    // Unit missing, deleted, or already occupied: still approve, no unit.
    const existing = await unitSchema.findById(targetUnitId);
    if (!existing) {
      unitMessage = "The selected unit no longer exists. An admin must assign another unit.";
    } else if (existing.assignedTenant) {
      unitMessage = `Unit ${existing.unitNumber} is already occupied. An admin must assign another unit.`;
    } else {
      unitMessage = "Could not assign the unit. An admin must assign another unit.";
    }
  };

  if (unitId) {
    // Explicit unit requested by the admin.
    if (!mongoose.isValidObjectId(unitId)) {
      unitMessage = "Invalid unit ID supplied. An admin must assign another unit.";
    } else {
      await claimAndAttach(unitId);
    }
  } else {
    // No explicit unit: fall back to the user's latest live booking (not
    // rejected/cancelled/expired) and claim that unit.
    const latestBooking = await bookingSchema
      .findOne({
        $or: [{ user: tenant._id }, { "guest.email": tenant.email }],
        status: { $nin: NON_LIVE_BOOKING_STATUSES },
      })
      .sort({ createdAt: -1 })
      .lean();

    if (latestBooking && latestBooking.unit) {
      await claimAndAttach(latestBooking.unit);
    } else {
      unitMessage = "No live booking found for this user. An admin must assign a unit.";
    }
  }

  await tenant.save();
  await invalidateCache("admin", "tenants", "units", "tenant", "public");

  const populated = await authSchema
    .findById(tenant._id)
    .populate("assignedUnit", "unitNumber floor rentAmount assignedMonth");

  return res.status(200).json({
    success: true,
    message: unitAssigned
      ? "Tenant approved and unit assigned successfully"
      : "User approved successfully, but no unit was assigned.",
    tenant: populated,
    unitAssigned,
    unit: assignedUnit,
    ...(unitMessage ? { message: unitMessage } : {}),
  });
});

module.exports = { updateApprovalStatus };
