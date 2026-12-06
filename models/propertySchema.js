const mongoose = require("mongoose");

const propertySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      trim: true,
      default: "",
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      default: "primary-property",
    },
    currency: {
      type: String,
      trim: true,
      uppercase: true,
      default: "BDT",
    },
    timezone: {
      type: String,
      trim: true,
      default: "Asia/Dhaka",
    },
    checkInTime: {
      type: String,
      trim: true,
      default: "14:00",
    },
    checkOutTime: {
      type: String,
      trim: true,
      default: "11:00",
    },
    taxPercent: {
      type: Number,
      min: 0,
      max: 100,
      default: 5,
    },
    serviceChargePercent: {
      type: Number,
      min: 0,
      max: 100,
      default: 5,
    },
    cleaningFee: {
      type: Number,
      min: 0,
      default: 500,
    },
    // Deprecated: bookings always use instant hold; kept only for legacy documents.
    approvalMode: {
      type: String,
      enum: ["manual", "instant"],
      default: "instant",
    },
    pendingHoldHours: {
      type: Number,
      min: 1,
      default: 24,
    },
    approvedHoldHours: {
      type: Number,
      min: 1,
      default: 12,
    },
    paymentHoldMinutes: {
      type: Number,
      min: 5,
      max: 1440,
      default: 30,
    },
    minNights: {
      type: Number,
      min: 1,
      default: 1,
    },
    maxNights: {
      type: Number,
      min: 1,
      default: 90,
    },
    weeklyThresholdNights: {
      type: Number,
      min: 2,
      default: 7,
    },
    fortnightThresholdNights: {
      type: Number,
      min: 3,
      default: 15,
    },
    monthlyThresholdNights: {
      type: Number,
      min: 7,
      default: 30,
    },
    modules: {
      longTermRental: {
        type: Boolean,
        default: true,
      },
    },
    payments: {
      onlineEnabled: {
        type: Boolean,
        default: false,
      },
      offlineInstructions: {
        type: String,
        trim: true,
        default: "",
      },
    },
    cancellationPolicy: {
      type: String,
      trim: true,
      default:
        "Free cancellation before payment confirmation. Confirmed bookings cancelled later are subject to property review for refund.",
    },
    contact: {
      email: { type: String, trim: true, default: "" },
      phone: { type: String, trim: true, default: "" },
      whatsapp: { type: String, trim: true, default: "" },
      address: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      country: { type: String, trim: true, default: "" },
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model("Property", propertySchema);
