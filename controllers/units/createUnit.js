const mongoose = require("mongoose");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { uploadCloudinary } = require("../../helpers/cloudinary/cloudinaryUtils");
const { parseNumber } = require("../../helpers/numbers");

const parseBoolean = (val) => {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return undefined;
};

const createUnit = asyncHandler(async (req, res) => {
  const {
    unitNumber,
    property,
    category,
    floor,
    floorLevel,
    view,
    isBookable,
    nightlyPremium,
    sizeSqft,
    bedrooms,
    rentAmount,
    rentDueDay,
    description,
  } = req.body;

  const images = req.files;
  const cleanUnitNumber = typeof unitNumber === "string" ? unitNumber.trim() : "";

  if (!cleanUnitNumber) {
    return res.status(400).json({
      success: false,
      message: "Unit number is required",
    });
  }

  if (property && !mongoose.isValidObjectId(property)) {
    return res.status(400).json({ success: false, message: "Invalid property ID" });
  }
  if (category && !mongoose.isValidObjectId(category)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const rent = parseNumber(rentAmount, "Rent amount", { required: true, min: 0 });
  if (rent.error) {
    return res.status(400).json({ success: false, message: rent.error });
  }

  const dueDay = parseNumber(rentDueDay, "Rent due day", { min: 1, max: 31, integer: true });
  if (dueDay.error) {
    return res.status(400).json({ success: false, message: dueDay.error });
  }

  const size = parseNumber(sizeSqft, "Size", { min: 0 });
  if (size.error) {
    return res.status(400).json({ success: false, message: size.error });
  }

  const beds = parseNumber(bedrooms, "Bedrooms", { min: 0, integer: true });
  if (beds.error) {
    return res.status(400).json({ success: false, message: beds.error });
  }

  const fLevel = parseNumber(floorLevel, "Floor level", { min: 1, integer: true });
  if (fLevel.error) {
    return res.status(400).json({ success: false, message: fLevel.error });
  }

  const premium = parseNumber(nightlyPremium, "Nightly premium", { min: 0 });
  if (premium.error) {
    return res.status(400).json({ success: false, message: premium.error });
  }

  const existingUnit = await unitSchema.findOne({
    unitNumber: cleanUnitNumber,
  });

  if (existingUnit) {
    return res.status(409).json({
      success: false,
      message: "Unit number already exists",
    });
  }

  const imageUrls = [];

  if (images?.length) {
    for (const image of images) {
      const imageUrl = await uploadCloudinary({
        mimetype: image.mimetype,
        imgBuffer: image.buffer,
      });

      imageUrls.push(imageUrl);
    }
  }

  const bookable = parseBoolean(isBookable);

  const unit = await unitSchema.create({
    unitNumber: cleanUnitNumber,
    property: property || null,
    category: category || null,
    floor,
    floorLevel: fLevel.value ?? 1,
    view: typeof view === "string" && view.trim() ? view.trim() : undefined,
    isBookable: bookable !== undefined ? bookable : true,
    nightlyPremium: premium.value ?? 0,
    sizeSqft: size.value,
    bedrooms: beds.value,
    rentAmount: rent.value,
    rentDueDay: dueDay.value ?? 1,
    description,
    images: imageUrls,
  });

  return res.status(201).json({
    success: true,
    message: "Unit created successfully",
    unit,
  });
});

module.exports = {
  createUnit,
};
