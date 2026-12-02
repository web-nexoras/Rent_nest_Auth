const mongoose = require("mongoose");
const categorySchema = require("../../models/categorySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");

// Admin: get single category by ID
const getCategoryById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid category ID" });
  }

  const category = await categorySchema.findById(id).populate("property", "name slug currency");
  if (!category) {
    return res.status(404).json({ success: false, message: "Category not found" });
  }

  return res.status(200).json({ success: true, category });
});

module.exports = { getCategoryById };
