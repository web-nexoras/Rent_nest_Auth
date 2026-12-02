const unitSchema = require("../../models/unitSchema");
const mongoose = require("mongoose");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  uploadCloudinary,
  destroyFromCloudinary,
} = require("../../helpers/cloudinary/cloudinaryUtils");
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

const updateUnit = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid unit ID",
    });
  }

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
  const unit = await unitSchema.findById(id);

  if (!unit) {
    return res.status(404).json({
      success: false,
      message: "Unit not found",
    });
  }

  if (unitNumber !== undefined) {
    if (typeof unitNumber !== "string" || !unitNumber.trim()) {
      return res.status(400).json({
        success: false,
        message: "Unit number cannot be empty",
      });
    }

    const existingUnit = await unitSchema.findOne({
      unitNumber: unitNumber.trim(),
      _id: { $ne: id },
    });

    if (existingUnit) {
      return res.status(409).json({
        success: false,
        message: "Unit number already exists",
      });
    }

    unit.unitNumber = unitNumber.trim();
  }

  if (property !== undefined) {
    if (property && !mongoose.isValidObjectId(property)) {
      return res.status(400).json({ success: false, message: "Invalid property ID" });
    }
    unit.property = property || null;
  }

  if (category !== undefined) {
    if (category && !mongoose.isValidObjectId(category)) {
      return res.status(400).json({ success: false, message: "Invalid category ID" });
    }
    unit.category = category || null;
  }

  if (floor !== undefined) unit.floor = floor;

  if (floorLevel !== undefined) {
    const fLevel = parseNumber(floorLevel, "Floor level", { min: 1, integer: true });
    if (fLevel.error) {
      return res.status(400).json({ success: false, message: fLevel.error });
    }
    unit.floorLevel = fLevel.value;
  }

  if (view !== undefined) unit.view = String(view).trim();

  if (isBookable !== undefined) {
    const bookable = parseBoolean(isBookable);
    if (bookable === undefined) {
      return res.status(400).json({ success: false, message: "isBookable must be a boolean" });
    }
    unit.isBookable = bookable;
  }

  if (nightlyPremium !== undefined) {
    const premium = parseNumber(nightlyPremium, "Nightly premium", { min: 0 });
    if (premium.error) {
      return res.status(400).json({ success: false, message: premium.error });
    }
    unit.nightlyPremium = premium.value;
  }

  if (sizeSqft !== undefined) {
    const size = parseNumber(sizeSqft, "Size", { min: 0 });
    if (size.error) {
      return res.status(400).json({ success: false, message: size.error });
    }
    unit.sizeSqft = size.value;
  }

  if (bedrooms !== undefined) {
    const beds = parseNumber(bedrooms, "Bedrooms", { min: 0, integer: true });
    if (beds.error) {
      return res.status(400).json({ success: false, message: beds.error });
    }
    unit.bedrooms = beds.value;
  }

  if (rentAmount !== undefined) {
    const rent = parseNumber(rentAmount, "Rent amount", {
      required: true,
      min: 0,
    });
    if (rent.error) {
      return res.status(400).json({ success: false, message: rent.error });
    }
    unit.rentAmount = rent.value;
  }

  if (rentDueDay !== undefined) {
    const dueDay = parseNumber(rentDueDay, "Rent due day", {
      min: 1,
      max: 31,
      integer: true,
    });
    if (dueDay.error) {
      return res.status(400).json({ success: false, message: dueDay.error });
    }
    unit.rentDueDay = dueDay.value;
  }

  if (description !== undefined) unit.description = description;

  // Upload new unit images and delete replaced images from Cloudinary
  if (images?.length) {
    const newImageUrls = [];

    for (const image of images) {
      const imageUrl = await uploadCloudinary({
        mimetype: image.mimetype,
        imgBuffer: image.buffer,
      });

      newImageUrls.push(imageUrl);
    }

    if (unit.images?.length) {
      for (const oldImage of unit.images) {
        try {
          await destroyFromCloudinary(oldImage);
        } catch (error) {
          console.error("Old unit image delete error:", error);
        }
      }
    }

    unit.images = newImageUrls;
  }

  await unit.save();

  return res.status(200).json({
    success: true,
    message: "Unit updated successfully",
    unit,
  });
});

module.exports = {
  updateUnit,
};
