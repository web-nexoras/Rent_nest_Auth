const guestNoteSchema = require("../../models/guestNoteSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  findBookingsByGuestKey,
  normalizeGuestKeyParam,
} = require("../../helpers/guests/guestService");

// PUT /api/v1/guests/:key/note (and /admin/guests/:key/note)
const updateGuestNote = asyncHandler(async (req, res) => {
  const key = normalizeGuestKeyParam(req.params.key);
  if (!key) {
    return res.status(400).json({ success: false, message: "Guest key is required" });
  }

  const { bookings } = await findBookingsByGuestKey(key);
  if (bookings.length === 0) {
    return res.status(404).json({ success: false, message: "Guest not found" });
  }

  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

  const updated = await guestNoteSchema.findOneAndUpdate(
    { key },
    {
      $set: {
        key,
        note,
        updatedBy: req.user?._id || null,
        updatedByEmail: req.user?.email || "admin",
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  return res.status(200).json({
    success: true,
    message: "Guest note saved",
    guestNote: updated,
  });
});

module.exports = { updateGuestNote };
