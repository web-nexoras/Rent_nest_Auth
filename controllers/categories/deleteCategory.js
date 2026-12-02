const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { destroyFromCloudinary } = require("../../helpers/cloudinary/cloudinaryUtils");

// Admin: delete category (if no units reference it)
const deleteCategory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const category = await categorySchema.findById(id);
  if (!category) {
    return res.status(404).json({ success: false, message: "Category not found" });
  }

  const attachedUnits = await unitSchema.countDocuments({ category: id });
  if (attachedUnits > 0) {
    return res.status(409).json({
      success: false,
      message: `Cannot delete category with ${attachedUnits} assigned unit(s). Reassign units or mark category inactive.`,
    });
  }

  for (const img of category.images || []) {
    try {
      await destroyFromCloudinary(img);
    } catch (err) {
      console.error("Category image delete error:", err.message);
    }
  }

  await category.deleteOne();

  return res.status(200).json({
    success: true,
    message: "Category deleted successfully",
  });
});

module.exports = { deleteCategory };
