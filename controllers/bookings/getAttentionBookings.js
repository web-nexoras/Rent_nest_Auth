const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { computeOverdueInfo } = require("../../helpers/booking/stayService");

const NEAR_EXPIRY_WINDOW_MS = 10 * 60 * 1000;

// GET /api/v1/bookings/attention & /api/v1/admin/bookings/attention
const getAttentionBookings = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const property = await getOrInitProperty();
  const now = new Date();
  const nowMs = now.getTime();
  const nearExpiryThreshold = new Date(nowMs + NEAR_EXPIRY_WINDOW_MS);

  const [activeBookings, refundDueBookings, nearExpiryBookings] = await Promise.all([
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
    bookingSchema
      .find({
        status: { $in: ["approved", "pending"] },
        paymentStatus: { $in: ["unpaid", "pending", "failed"] },
        expiresAt: { $gt: now, $lte: nearExpiryThreshold },
      })
      .populate("property", "name timezone checkOutTime")
      .populate("unit", "unitNumber floor floorLevel")
      .populate("category", "name slug")
      .sort({ expiresAt: 1 })
      .lean(),
  ]);

  const overdue = [];
  const overstay = [];
  const noShow = [];

  for (const booking of activeBookings) {
    const { overdue: isOverdue, overdueMinutes } = computeOverdueInfo({
      booking,
      property: booking.property || property,
      now,
    });

    if (isOverdue) {
      const enriched = { ...booking, overdue: true, overdueMinutes };
      overdue.push(enriched);
      if (booking.status === "checked_in") {
        overstay.push(enriched);
      } else if (booking.status === "confirmed") {
        noShow.push(enriched);
      }
    }
  }

  return res.status(200).json({
    success: true,
    counts: {
      overdue: overdue.length,
      overstay: overstay.length,
      noShow: noShow.length,
      refundDue: refundDueBookings.length,
      refund_due: refundDueBookings.length,
      unpaidNearExpiry: nearExpiryBookings.length,
    },
    overdue,
    overstay,
    noShow,
    refundDue: refundDueBookings,
    refund_due: refundDueBookings,
    unpaidNearExpiry: nearExpiryBookings,
  });
});

module.exports = { getAttentionBookings };
