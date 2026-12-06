const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema(
  {
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Property",
      required: [true, "Property reference is required"],
      index: true,
    },
    name: {
      type: String,
      required: [true, "Category name is required"],
      trim: true,
    },
    slug: {
      type: String,
      required: [true, "Category slug is required"],
      unique: true,
      trim: true,
      lowercase: true,
    },
    // Internal tier classification (excluded from public guest responses)
    tier: {
      type: String,
      enum: ["economy", "comfort", "luxury"],
      required: [true, "Category tier is required"],
    },
    description: {
      type: String,
      trim: true,
      default: "",
    },
    images: [
      {
        type: String,
        trim: true,
      },
    ],
    amenities: [
      {
        type: String,
        trim: true,
      },
    ],
    sizeSqft: {
      type: Number,
      min: 0,
      required: [true, "Size in sqft is required"],
    },
    bedrooms: {
      type: Number,
      min: 0,
      required: [true, "Bedrooms count is required"],
    },
    bathrooms: {
      type: Number,
      min: 1,
      default: 1,
    },
    maxGuests: {
      type: Number,
      min: 1,
      required: [true, "Max guests is required"],
    },
    bedType: {
      type: String,
      trim: true,
      default: "Queen Bed",
    },
    nightlyRate: {
      type: Number,
      min: 0,
      required: [true, "Nightly rate is required"],
    },
    weeklyDiscountPercent: {
      type: Number,
      min: 0,
      max: 100,
      default: 10,
    },
    fortnightDiscountPercent: {
      type: Number,
      min: 0,
      max: 90,
      default: 0,
    },
    monthlyRate: {
      type: Number,
      min: 0,
      required: [true, "Monthly rate is required"],
    },
    minNights: {
      type: Number,
      min: 1,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model("Category", categorySchema);
