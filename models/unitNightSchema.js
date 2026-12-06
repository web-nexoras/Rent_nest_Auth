const mongoose = require("mongoose");

const unitNightSchema = new mongoose.Schema(
  {
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Property",
      required: true,
      index: true,
    },
    unit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Unit",
      required: true,
    },
    unitNumber: {
      type: String,
      trim: true,
      default: "",
    },
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      default: null,
      index: true,
    },
    extensionId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    kind: {
      type: String,
      enum: ["booking", "block"],
      required: true,
      default: "booking",
    },
    blockReason: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { timestamps: true },
);

// Prevent double-booking or overlapping blocks on the same unit and night
unitNightSchema.index({ unit: 1, date: 1 }, { unique: true });

module.exports = mongoose.model("UnitNight", unitNightSchema);
