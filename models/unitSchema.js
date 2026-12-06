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

module.exports = mongoose.model("Unit", unitSchema);
