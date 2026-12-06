require("dotenv").config();

const mongoose = require("mongoose");
const bookingSchema = require("../models/bookingSchema");

/**
 * Read-only utility to inspect any legacy bookings still sitting in status "pending"
 * before deprecating the legacy approve/reject endpoints completely.
 */
async function listPendingBookings() {
  const bookings = await bookingSchema
    .find({ status: "pending" })
    .select("code unitNumber categoryName guest checkIn checkOut nights pricing.total expiresAt createdAt")
    .sort({ createdAt: 1 })
    .lean();

  return {
    count: bookings.length,
    bookings: bookings.map((b) => ({
      id: String(b._id),
      code: b.code,
      unitNumber: b.unitNumber || "",
      categoryName: b.categoryName || "",
      guest: b.guest || {},
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      nights: b.nights,
      total: b.pricing?.total || 0,
      expiresAt: b.expiresAt || null,
      createdAt: b.createdAt || null,
    })),
  };
}

if (require.main === module) {
  (async () => {
    const uri = process.env.DB_URL || process.env.MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
      console.error("DB_URL / MONGO_URL / MONGODB_URI is not configured");
      process.exit(1);
    }

    await mongoose.connect(uri);
    try {
      const report = await listPendingBookings();
      console.log(JSON.stringify(report, null, 2));
    } finally {
      await mongoose.disconnect();
    }
  })().catch((err) => {
    console.error("listPendingBookings error:", err.message);
    process.exit(1);
  });
}

module.exports = { listPendingBookings };
