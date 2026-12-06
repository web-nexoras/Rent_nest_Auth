const mongoose = require("mongoose");

const propertySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Property name is required"],
      trim: true,
      default: "Rent Nest Dhaka",
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      default: "rent-nest-dhaka",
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
    cancellationPolicy: {
      type: String,
      trim: true,
      default:
        "Free cancellation before payment confirmation. Confirmed bookings cancelled later are subject to property review for refund.",
    },
    contact: {
      email: { type: String, trim: true, default: "webnexoras.bd@gmail.com" },
      phone: { type: String, trim: true, default: "01894277518" },
      whatsapp: { type: String, trim: true, default: "01894277518" },
      address: { type: String, trim: true, default: "Plot 12, Road 7, Banani, Dhaka 1213" },
      city: { type: String, trim: true, default: "Dhaka" },
      country: { type: String, trim: true, default: "Bangladesh" },
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model("Property", propertySchema);
