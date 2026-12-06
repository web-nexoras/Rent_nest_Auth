const mongoose = require("mongoose");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const {
  isValidEmail,
  isValidPhone,
  normalizePhone,
} = require("../../helpers/auth/authUtils");
const { getCurrentMonth } = require("../../helpers/month");
const { invalidateCache } = require("../../middlewares/redisCache");
const { checkFutureBookingConflict } = require("../../helpers/units/unitNightConflict");

// Release a unit back to vacant and clear the tenant's reference to it.
const releaseUnit = async (unitId, tenantId) => {
  if (!unitId || !mongoose.isValidObjectId(unitId)) return;
  await unitSchema.findByIdAndUpdate(unitId, {
    assignedTenant: null,
    assignedMonth: null,
    status: "vacant",
  });
};

// Update tenant profile, credentials, status, or assigned unit
const updateTenantByAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid tenant ID",
    });
  }

  const tenant = await authSchema.findById(id).select("+password");

  if (!tenant || tenant.role !== "tenant") {
    return res.status(404).json({
      success: false,
      message: "Tenant not found",
    });
  }

  const {
    name,
    email,
    phone,
    password,
    nidNumber,
    occupation,
    presentAddress,
    permanentAddress,
    approvalStatus,
    isActive,
    unitId,
  } = req.body;

  if (name !== undefined) {
    const trimmed = String(name).trim();
    if (trimmed.length < 3 || trimmed.length > 25) {
      return res.status(400).json({
        success: false,
        message: "Name must be between 3 and 25 characters",
      });
    }
    tenant.name = trimmed;
  }

  if (email !== undefined) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid email address",
      });
    }
    const duplicate = await authSchema.findOne({
      email: cleanEmail,
      _id: { $ne: tenant._id },
    });
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: "Another account is already using this email",
      });
    }
    tenant.email = cleanEmail;
  }

  if (phone !== undefined) {
    if (typeof phone !== "string" || !isValidPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid phone number",
      });
    }
    const rawPhone = phone.trim();
    const normalizedPhone = normalizePhone(rawPhone);
    const localPhone = normalizedPhone.replace(/^\+88/, "");
    const duplicate = await authSchema.findOne({
      phone: { $in: [rawPhone, normalizedPhone, localPhone] },
      _id: { $ne: tenant._id },
    });
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: "Another account is already using this phone number",
      });
    }
    tenant.phone = normalizedPhone;
  }

  if (password !== undefined && String(password).trim() !== "") {
    if (String(password).length < 6) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 6 characters",
      });
    }
    tenant.password = String(password);
    tenant.isVerified = true;
  }

  if (nidNumber !== undefined) tenant.nidNumber = String(nidNumber).trim();
  if (occupation !== undefined) tenant.occupation = String(occupation).trim();
  if (presentAddress !== undefined) tenant.presentAddress = String(presentAddress).trim();
  if (permanentAddress !== undefined) tenant.permanentAddress = String(permanentAddress).trim();

  if (approvalStatus !== undefined) {
    if (!["pending", "approved", "rejected"].includes(approvalStatus)) {
      return res.status(400).json({
        success: false,
        message: "Invalid approval status",
      });
    }
    tenant.approvalStatus = approvalStatus;
    if (approvalStatus === "approved") {
      tenant.isVerified = true;
    }
  }

  if (isActive !== undefined) {
    tenant.isActive = Boolean(isActive);
  }

  // B7: Reassign or unassign flat. Validate and atomically claim the NEW unit
  // FIRST, then release the OLD one. Roll back on failure.
  const currentUnitId = tenant.assignedUnit ? String(tenant.assignedUnit) : "";
  const targetUnitId = unitId ? String(unitId) : "";
  let changingUnit = unitId !== undefined && currentUnitId !== targetUnitId;

  if (changingUnit) {
    // Unassign request (targetUnitId empty) or switching units.
    if (!targetUnitId) {
      // Unassign: release the current unit.
      await releaseUnit(currentUnitId, tenant._id);
      tenant.assignedUnit = null;
      tenant.leaseExpiresAt = null;
      changingUnit = false;
    } else {
      if (!mongoose.isValidObjectId(targetUnitId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid target unit ID",
        });
      }
      const targetUnit = await unitSchema.findById(targetUnitId);
      if (!targetUnit) {
        return res.status(404).json({
          success: false,
          message: "Target unit not found",
        });
      }

      // B9: refuse to permanently assign if the unit has future short-stay
      // bookings by other people.
      const conflict = await checkFutureBookingConflict(targetUnit._id, tenant._id, tenant.email);
      if (conflict.conflict) {
        return res.status(409).json({
          success: false,
          message: conflict.reason,
        });
      }

      // B7/B8: atomically claim the NEW unit while it is still vacant. If it is
      // missing or already occupied we fail HERE, before touching the old unit.
      const assignedMonth = getCurrentMonth();
      const claimed = await unitSchema.findOneAndUpdate(
        { _id: targetUnitId, assignedTenant: null },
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
          message: `Unit ${targetUnit.unitNumber} is already occupied`,
        });
      }

      try {
        tenant.assignedUnit = targetUnit._id;
        tenant.leaseExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        tenant.approvalStatus = "approved";
        tenant.isVerified = true;
        await tenant.save();
        // Release the OLD unit only after the tenant has been saved to the new one.
        if (currentUnitId) {
          await releaseUnit(currentUnitId, tenant._id);
        }
      } catch (err) {
        // Roll back: release the newly claimed unit and try to restore the old one.
        await releaseUnit(targetUnitId, tenant._id);
        if (currentUnitId) {
          await unitSchema.findOneAndUpdate(
            { _id: currentUnitId, assignedTenant: null },
            {
              assignedTenant: tenant._id,
              assignedMonth: getCurrentMonth(),
              status: "occupied",
            },
          );
        }
        throw err;
      }
    }
  }

  // B7 rule: rejecting or deactivating a tenant releases their unit. A tenant
  // who is not approved/active cannot hold a permanent unit.
  const shouldRelease =
    tenant.approvalStatus === "rejected" || tenant.isActive === false;
  if (shouldRelease && tenant.assignedUnit) {
    await releaseUnit(tenant.assignedUnit, tenant._id);
    tenant.assignedUnit = null;
    tenant.leaseExpiresAt = null;
  }

  await tenant.save();
  await invalidateCache("admin", "units", "tenants", "payments");

  const updated = await authSchema
    .findById(tenant._id)
    .populate("assignedUnit", "unitNumber floor rentAmount assignedMonth");

  return res.status(200).json({
    success: true,
    message: "Tenant details updated successfully",
    tenant: updated,
  });
});

module.exports = { updateTenantByAdmin };
