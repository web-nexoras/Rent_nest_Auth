const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const mongoose = require("mongoose");
const { asyncHandler } = require("../../middlewares/asyncHandler");

const getSingleUnit = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid unit ID" });
  }

  const unit = await unitSchema.findById(id).populate("category", "name slug nightlyRate");

  if (!unit) {
    return res.status(404).json({
      success: false,
      message: "Unit not found",
    });
  }

  if (req.user.role !== "admin") {
    const email = String(req.user.email || "").trim().toLowerCase();
    const hasAccess = await bookingSchema.exists({
      unit: unit._id,
      status: { $in: ["confirmed", "checked_in"] },
      $or: [{ user: req.user._id }, ...(email ? [{ "guest.email": email }] : [])],
    });
    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message: "You can only view a unit for an active stay",
      });
    }
  }

  return res.status(200).json({
    success: true,
    unit,
  });
});

module.exports = { getSingleUnit };
