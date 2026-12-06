const bookingSchema = require("../../models/bookingSchema");
const bookingEmails = require("../email/bookingEmails");
const { getZonedDateTimeUtcMs } = require("./dates");

const CLAIM_LEASE_MS = 10 * 60 * 1000;
let inFlightRun = null;

const getCheckOutDeadlineMs = (booking) =>
  getZonedDateTimeUtcMs({
    dateStr: booking.checkOut,
    timeStr: booking.property?.checkOutTime || "11:00",
    timezone: booking.property?.timezone || "Asia/Dhaka",
    fallbackTime: "11:00",
  });

const isCheckOutDue = (booking, now = new Date()) => {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const deadlineMs = getCheckOutDeadlineMs(booking);
  if (deadlineMs === null) return false;
  return nowMs >= deadlineMs;
};

const runCheckOutReminders = async ({ now = new Date() } = {}) => {
  if (inFlightRun) return inFlightRun;

  inFlightRun = (async () => {
    const candidates = await bookingSchema
      .find({
        status: { $in: ["confirmed", "checked_in"] },
        "alerts.checkoutEmailAt": null,
        checkOutReminderSentAt: null,
      })
      .populate("property", "name timezone checkOutTime contact")
      .populate("unit", "unitNumber floor")
      .lean();

    let sentCount = 0;
    for (const booking of candidates) {
      if (!booking.guest?.email || !isCheckOutDue(booking, now)) continue;

      const claimedAt = new Date(now instanceof Date ? now.getTime() : Date.now());
      const leaseExpiredAt = new Date(claimedAt.getTime() - CLAIM_LEASE_MS);
      const claimed = await bookingSchema.findOneAndUpdate(
        {
          _id: booking._id,
          status: { $in: ["confirmed", "checked_in"] },
          "alerts.checkoutEmailAt": null,
          checkOutReminderSentAt: null,
          $or: [
            { checkOutReminderClaimedAt: null },
            { checkOutReminderClaimedAt: { $lte: leaseExpiredAt } },
          ],
        },
        { $set: { checkOutReminderClaimedAt: claimedAt } },
        { returnDocument: "after" },
      );
      if (!claimed) continue;

      try {
        const delivered = await bookingEmails.sendBookingCheckOutReminderEmail({
          booking,
          unit: booking.unit,
          property: booking.property,
        });
        if (!delivered) throw new Error("Email provider did not deliver the check-out reminder");

        const sentAt = new Date(now instanceof Date ? now.getTime() : Date.now());
        await bookingSchema.updateOne(
          { _id: booking._id, checkOutReminderClaimedAt: claimedAt },
          {
            $set: {
              "alerts.checkoutEmailAt": sentAt,
              checkOutReminderSentAt: sentAt,
            },
            $unset: { checkOutReminderClaimedAt: 1 },
          },
        );
        sentCount += 1;
      } catch (error) {
        await bookingSchema.updateOne(
          { _id: booking._id, checkOutReminderClaimedAt: claimedAt },
          { $unset: { checkOutReminderClaimedAt: 1 } },
        );
        console.error(`Check-out reminder failed for booking ${booking.code}:`, error.message);
      }
    }

    return { examinedCount: candidates.length, sentCount };
  })().finally(() => {
    inFlightRun = null;
  });

  return inFlightRun;
};

module.exports = { isCheckOutDue, runCheckOutReminders };
