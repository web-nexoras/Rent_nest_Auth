const mongoose = require("mongoose");

const bookingPaymentSchema = new mongoose.Schema(
  {
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Property",
      default: null,
      index: true,
    },
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      index: true,
    },
    extensionId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    tranId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      default: "BDT",
      uppercase: true,
      trim: true,
    },
    method: {
      type: String,
      default: "SSLCommerz",
      trim: true,
    },
    status: {
      type: String,
      enum: ["initiated", "paid", "failed", "cancelled", "refund_due", "refunded"],
      default: "initiated",
      index: true,
    },
    gateway: {
      valId: { type: String, default: null },
      bankTranId: { type: String, default: null },
      cardType: { type: String, default: null },
      cardIssuer: { type: String, default: null },
      storeAmount: { type: Number, default: null },
      validationStatus: { type: String, default: null },
      raw: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    paidAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model("BookingPayment", bookingPaymentSchema);
