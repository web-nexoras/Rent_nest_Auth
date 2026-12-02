const mongoose = require("mongoose");

const unitSchema = new mongoose.Schema(
  {
    unitNumber: {
      type: String,
      required: [true, "Unit number is required"],
      unique: true,
      trim: true,
    },
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Property",
      default: null,
      index: true,
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      default: null,
      index: true,
    },
    floor: {
      type: String,
      trim: true,
    },
    floorLevel: {
      type: Number,
      min: 1,
      default: 1,
    },
    view: {
      type: String,
      trim: true,
      default: "City View",
    },
    isBookable: {
      type: Boolean,
      default: true,
      index: true,
    },
    nightlyPremium: {
      type: Number,
      min: 0,
      default: 0,
    },
    sizeSqft: {
      type: Number,
      min: 0,
    },
    bedrooms: {
      type: Number,
      min: 0,
    },
    rentAmount: {
      type: Number,
      required: [true, "Rent amount is required"],
      min: 0,
    },
    rentDueDay: {
      type: Number,
      min: 1,
      max: 31,
      default: 1,
    },
    status: {
      type: String,
      enum: ["vacant", "occupied"],
      default: "vacant",
    },
    assignedMonth: {
      type: String,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
      default: null,
    },
    assignedTenant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    description: {
      type: String,
      trim: true,
    },
    images: [
      {
        type: String,
        trim: true,
      },
    ],
  },
  { timestamps: true },
);

// Sync unit occupancy status with assignedTenant
unitSchema.pre("save", function () {
  this.status = this.assignedTenant ? "occupied" : "vacant";
  if (!this.assignedTenant) this.assignedMonth = null;
});

module.exports = mongoose.model("Unit", unitSchema);
