const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  getCheckOutDeadlineUtcMs,
  getGraceHours,
} = require("../../helpers/booking/bookingLifecycleCronService");

// GET /api/v1/admin/bookings/attention
const getAttentionBookings = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const nowMs = Date.now();
  const graceMs = getGraceHours() * 60 * 60 * 1000;

  const [activeBookings, refundDueBookings] = await Promise.all([
    bookingSchema
      .find({ status: { $in: ["checked_in", "confirmed"] } })
      .populate("property", "name timezone checkOutTime")
      .populate("unit", "unitNumber floor floorLevel")
      .populate("category", "name slug")
      .sort({ checkOut: 1 })
      .lean(),
    bookingSchema
      .find({ paymentStatus: "refund_due" })
      .populate("property", "name timezone checkOutTime")
      .populate("unit", "unitNumber floor floorLevel")
      .populate("category", "name slug")
      .sort({ updatedAt: -1 })
      .lean(),
  ]);

  const overstay = [];
  const noShow = [];

  for (const booking of activeBookings) {
    const deadlineMs = getCheckOutDeadlineUtcMs({
      checkOut: booking.checkOut,
      checkOutTime: booking.property?.checkOutTime,
      timezone: booking.property?.timezone,
    });

    if (booking.status === "checked_in") {
      if (booking.alerts?.overstayAt || (deadlineMs !== null && nowMs > deadlineMs)) {
        overstay.push(booking);
      }
    } else if (booking.status === "confirmed") {
      if (booking.alerts?.noShowAt || (deadlineMs !== null && nowMs >= deadlineMs + graceMs)) {
        noShow.push(booking);
      }
    }
  }

  return res.status(200).json({
    success: true,
    counts: {
      overstay: overstay.length,
      noShow: noShow.length,
      refundDue: refundDueBookings.length,
    },
    overstay,
    noShow,
    refundDue: refundDueBookings,
  });
});

module.exports = { getAttentionBookings };
