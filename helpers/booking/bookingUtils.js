const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { getOrInitProperty } = require("../property/propertyService");

const isDuplicateKeyError = (err) => {
  if (!err) return false;
  if (err.code === 11000) return true;
  if (Array.isArray(err.writeErrors) && err.writeErrors.some((w) => w.code === 11000)) return true;
  if (err.name === "MongoBulkWriteError" && err.code === 11000) return true;
  return false;
};

const normalizeDigits = (val = "") => String(val).replace(/\D/g, "");

const matchesGuestContact = (booking, { email, phone, contact }) => {
  const candidateEmail = (email || (contact && String(contact).includes("@") ? contact : "") || "")
    .trim()
    .toLowerCase();
  const candidatePhone = (phone || (contact && !String(contact).includes("@") ? contact : "") || "").trim();

  if (candidateEmail && booking.guest?.email?.toLowerCase() === candidateEmail) {
    return true;
  }

  if (candidatePhone) {
    if (booking.guest?.phone?.trim() === candidatePhone) return true;
    const storedDigits = normalizeDigits(booking.guest?.phone);
    const inputDigits = normalizeDigits(candidatePhone);
    if (storedDigits.length >= 6 && inputDigits.length >= 6) {
      if (storedDigits === inputDigits) return true;
      if (storedDigits.slice(-10) === inputDigits.slice(-10)) return true;
    }
  }

  return false;
};

const sanitizeBookingForGuest = (booking) => ({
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
  pricing: booking.pricing,
  expiresAt: booking.expiresAt,
  approvedAt: booking.approvedAt,
  confirmedAt: booking.confirmedAt,
  checkedInAt: booking.checkedInAt,
  completedAt: booking.completedAt,
  rejectedAt: booking.rejectedAt,
  cancelledAt: booking.cancelledAt,
  expiredAt: booking.expiredAt,
  rejectReason: booking.rejectReason || undefined,
  cancelReason: booking.cancelReason || undefined,
  guest: booking.guest,
  unit: booking.unit,
  category: booking.category,
  createdAt: booking.createdAt,
});

const findBookingByIdOrCode = async (idOrCode) => {
  const clean = String(idOrCode || "").trim();
  if (mongoose.isValidObjectId(clean)) {
    return bookingSchema.findById(clean);
  }
  return bookingSchema.findOne({ code: clean.toUpperCase() });
};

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

module.exports = {
  isDuplicateKeyError,
  matchesGuestContact,
  sanitizeBookingForGuest,
  findBookingByIdOrCode,
  buildInvoicePayload,
};
