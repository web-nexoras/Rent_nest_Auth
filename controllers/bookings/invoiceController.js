const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../property/propertyController");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { matchesGuestContact } = require("./publicBookingController");

const buildInvoicePayload = async (booking) => {
  const [property, payments] = await Promise.all([
    getOrInitProperty(),
    bookingPaymentSchema
      .find({ booking: booking._id })
      .select("tranId amount currency method status paidAt gateway.valId gateway.cardType createdAt")
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  return {
    invoiceNumber: `INV-${booking.code}`,
    issuedAt: booking.confirmedAt || booking.createdAt,
    property: {
      name: property.name,
      currency: property.currency,
      timezone: property.timezone,
      checkInTime: property.checkInTime,
      checkOutTime: property.checkOutTime,
      contact: property.contact,
    },
    booking: {
      _id: booking._id,
      code: booking.code,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: booking.nights,
      adults: booking.adults,
      children: booking.children,
      rateType: booking.rateType,
      confirmedAt: booking.confirmedAt,
      createdAt: booking.createdAt,
    },
    guest: booking.guest,
    unit: booking.unit,
    category: booking.category,
    pricing: booking.pricing,
    payments,
  };
};

// GET /api/v1/public/bookings/:code/invoice?email=... or ?phone=...
const getPublicBookingInvoice = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  await expireStaleBookings();

  const code = String(req.params.code || "").trim().toUpperCase();
  const { email, phone, contact } = req.query || {};

  if (!code || (!email && !phone && !contact)) {
    return res.status(400).json({
      success: false,
      message: "Booking code and guest email or phone are required",
    });
  }

  const booking = await bookingSchema
    .findOne({ code })
    .populate("unit", "unitNumber floor floorLevel view")
    .populate("category", "name slug bedrooms bathrooms")
    .lean();

  if (!booking || !matchesGuestContact(booking, { email, phone, contact })) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const invoice = await buildInvoicePayload(booking);
  return res.status(200).json({ success: true, invoice });
});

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

module.exports = {
  getPublicBookingInvoice,
  getAdminBookingInvoice,
};
