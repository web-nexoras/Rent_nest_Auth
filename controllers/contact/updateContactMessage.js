const mongoose = require("mongoose");
const contactMessageSchema = require("../../models/contactMessageSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");

// PATCH /api/v1/admin/contact-messages/:id
const updateContactMessage = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid message ID" });
  }

  const msg = await contactMessageSchema.findById(id);
  if (!msg) {
    return res.status(404).json({ success: false, message: "Contact message not found" });
  }

  const { status, adminNote } = req.body || {};
  if (status !== undefined) {
    if (!["new", "in_progress", "resolved"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "status must be one of new, in_progress, resolved",
      });
    }
    msg.status = status;
  }
  if (adminNote !== undefined) {
    msg.adminNote = String(adminNote).trim();
  }

  await msg.save();

  return res.status(200).json({
    success: true,
    message: "Contact message updated",
    contactMessage: msg,
  });
});

module.exports = { updateContactMessage };
