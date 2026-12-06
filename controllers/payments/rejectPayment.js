const { asyncHandler } = require("../../middlewares/asyncHandler");
const mongoose = require("mongoose");
const paymentSchema = require("../../models/paymentSchema");

// Reject a pending payment atomically. A double click cannot process the same
// payment twice because findOneAndUpdate only matches documents still in
// "pending" status; a second call matches nothing and returns 400.
const rejectPayment = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment ID",
    });
  }

  const payment = await paymentSchema.findOneAndUpdate(
    { _id: id, status: "pending" },
    {
      status: "rejected",
      verifiedBy: req.user._id,
      verifiedAt: new Date(),
    },
    { returnDocument: "after" },
  );

  if (!payment) {
    const existing = await paymentSchema.findById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Payment not found",
      });
    }
    return res.status(400).json({
      success: false,
      message: `This payment is already ${existing.status}`,
    });
  }

  return res.status(200).json({
    success: true,
    message: "Payment rejected",
    payment,
  });
});

module.exports = { rejectPayment };
