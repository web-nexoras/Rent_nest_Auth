const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");

// GET /api/v1/admin/bookings/:id
const getAdminBookingById = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const { id } = req.params;
  const query = mongoose.isValidObjectId(id)
    ? { _id: id }
    : { code: String(id || "").trim().toUpperCase() };

  const booking = await bookingSchema
    .findOne(query)
    .populate("unit", "unitNumber floor floorLevel view nightlyPremium images")
    .populate("category", "name slug nightlyRate monthlyRate maxGuests")
    .lean();

  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  return res.status(200).json({ success: true, booking });
});

module.exports = { getAdminBookingById };
