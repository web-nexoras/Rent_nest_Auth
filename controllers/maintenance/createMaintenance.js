const maintenanceSchema = require("../../models/maintenanceSchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { uploadCloudinary } = require("../../helpers/cloudinary/cloudinaryUtils");
const { getActiveStayBooking } = require("../../helpers/booking/stayService");

const CATEGORIES = ["plumbing", "electrical", "gas", "other"];

const createMaintenance = asyncHandler(async (req, res) => {
  const { category, description } = req.body || {};
  const images = req.files;

  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({
      success: false,
      message: `Category must be one of: ${CATEGORIES.join(", ")}`,
    });
  }

  if (typeof description !== "string" || !description.trim()) {
    return res.status(400).json({
      success: false,
      message: "Description is required",
    });
  }

  const activeBooking = await getActiveStayBooking({
    userId: req.user._id,
    email: req.user.email,
  });

  if (!activeBooking) {
    return res.status(403).json({
      success: false,
      message: "Maintenance requests are only available during an active stay.",
    });
  }

  const unit = await unitSchema.findById(activeBooking.unit).select("_id unitNumber floor").lean();
  if (!unit) {
    return res.status(404).json({
      success: false,
      message: "Stay unit not found",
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

  const maintenanceRequest = await maintenanceSchema.create({
    tenant: req.user._id,
    unit: unit._id,
    booking: activeBooking._id,
    category,
    description: description.trim(),
    images: imageUrls,
  });

  return res.status(201).json({
    success: true,
    message: "Maintenance request submitted successfully",
    maintenanceRequest,
  });
});

module.exports = { createMaintenance };
