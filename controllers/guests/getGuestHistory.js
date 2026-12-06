const guestNoteSchema = require("../../models/guestNoteSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const {
  aggregateGuestsFromBookings,
  normalizeGuestKeyParam,
} = require("../../helpers/guests/guestService");

// GET /api/v1/guests/:key/history (and /admin/guests/:key/history)
const getGuestHistory = asyncHandler(async (req, res) => {
  const key = normalizeGuestKeyParam(req.params.key);
  if (!key) {
    return res.status(400).json({ success: false, message: "Guest key is required" });
  }

  const property = await getOrInitProperty();
  const allGuests = await aggregateGuestsFromBookings({
    timezone: property?.timezone || "Asia/Dhaka",
  });

  const match = allGuests.find((g) => g.key === key);
  if (!match) {
    return res.status(404).json({ success: false, message: "Guest not found" });
  }

  const noteDoc = await guestNoteSchema.findOne({ key }).lean();
  const { bookings, latestActivityAt, ...summary } = match;

  // Chronological newest-first by checkIn then createdAt
  const history = [...bookings].sort((a, b) => {
    if (b.checkIn !== a.checkIn) return String(b.checkIn).localeCompare(String(a.checkIn));
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });

  return res.status(200).json({
    success: true,
    guest: {
      ...summary,
      note: noteDoc?.note || "",
      noteUpdatedAt: noteDoc?.updatedAt || null,
    },
    bookings: history,
  });
});

module.exports = { getGuestHistory };
