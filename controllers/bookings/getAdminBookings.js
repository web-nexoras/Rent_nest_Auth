const mongoose = require("mongoose");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { isValidDateStr } = require("../../helpers/booking/dates");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { parsePagination } = require("../../helpers/pagination");
const { isCheckOutDue } = require("../../helpers/booking/checkOutReminderService");
const { computeOverdueInfo } = require("../../helpers/booking/stayService");

// GET /api/v1/admin/bookings
const getAdminBookings = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const { status, paymentStatus, unitId, categoryId, search, from, to } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });

  const filter = {};
  if (status) filter.status = String(status).trim();
  if (paymentStatus) filter.paymentStatus = String(paymentStatus).trim();
  if (unitId && mongoose.isValidObjectId(unitId)) filter.unit = unitId;
  if (categoryId && mongoose.isValidObjectId(categoryId)) filter.category = categoryId;
  if (from && isValidDateStr(from)) filter.checkOut = { $gte: from };
  if (to && isValidDateStr(to)) filter.checkIn = { ...(filter.checkIn || {}), $lte: to };

  if (search && String(search).trim()) {
    const regex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [
      { code: regex },
      { "guest.name": regex },
      { "guest.email": regex },
      { "guest.phone": regex },
    ];
  }

  const [bookings, total, legacyPendingCount] = await Promise.all([
    bookingSchema
      .find(filter)
      .populate("property", "timezone checkOutTime")
      .populate("unit", "unitNumber floor floorLevel view")
      .populate("category", "name slug")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    bookingSchema.countDocuments(filter),
    bookingSchema.countDocuments({ status: "pending" }),
  ]);

  const now = new Date();
  return res.status(200).json({
    success: true,
    page,
    limit,
    total,
    legacyPendingCount,
    pages: Math.ceil(total / limit) || 1,
    bookings: bookings.map((booking) => {
      const { overdue, overdueMinutes } = computeOverdueInfo({ booking, now });
      return {
        ...booking,
        overdue,
        overdueMinutes,
        checkoutDue:
          ["confirmed", "checked_in"].includes(booking.status) && isCheckOutDue(booking, now),
      };
    }),
  });
});

module.exports = { getAdminBookings };
