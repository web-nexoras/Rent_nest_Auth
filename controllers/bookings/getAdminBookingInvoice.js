const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { buildInvoicePayload } = require("../../helpers/booking/bookingUtils");

// GET /api/v1/admin/bookings/:id/invoice
const getAdminBookingInvoice = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const { id } = req.params;
  const query = mongoose.isValidObjectId(id)
    ? { _id: id }
    : { code: String(id || "").trim().toUpperCase() };

  const booking = await bookingSchema
    .findOne(query)
    .populate("unit", "unitNumber floor floorLevel view")
    .populate("category", "name slug bedrooms bathrooms")
    .lean();

  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const invoice = await buildInvoicePayload(booking);
  return res.status(200).json({ success: true, invoice });
});

module.exports = { getAdminBookingInvoice };
