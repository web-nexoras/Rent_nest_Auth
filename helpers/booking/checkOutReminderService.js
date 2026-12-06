const bookingSchema = require("../../models/bookingSchema");
const bookingEmails = require("../email/bookingEmails");
const { getTodayInTimezone } = require("./dates");

const CLAIM_LEASE_MS = 10 * 60 * 1000;
let inFlightRun = null;

const getTimeInTimezone = (timezone, now) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = parts.find((part) => part.type === "hour")?.value || "00";
  const minute = parts.find((part) => part.type === "minute")?.value || "00";
  return `${hour}:${minute}`;
};

const isCheckOutDue = (booking, now) => {
  const timezone = booking.property?.timezone || "Asia/Dhaka";
  const localToday = getTodayInTimezone(timezone, now);
  if (booking.checkOut < localToday) return true;
  if (booking.checkOut > localToday) return false;

  const checkOutTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(booking.property?.checkOutTime || "")
    ? booking.property.checkOutTime
    : "11:00";
  try {
    return getTimeInTimezone(timezone, now) >= checkOutTime;
  } catch {
    return getTimeInTimezone("Asia/Dhaka", now) >= checkOutTime;
  }
};

const runCheckOutReminders = async ({ now = new Date() } = {}) => {
  if (inFlightRun) return inFlightRun;

  inFlightRun = (async () => {
    const candidates = await bookingSchema
      .find({ status: "checked_in", checkOutReminderSentAt: null })
      .populate("property", "name timezone checkOutTime")
      .populate("unit", "unitNumber")
      .lean();

    let sentCount = 0;
    for (const booking of candidates) {
      if (!booking.guest?.email || !isCheckOutDue(booking, now)) continue;

      const claimedAt = new Date();
      const leaseExpiredAt = new Date(claimedAt.getTime() - CLAIM_LEASE_MS);
      const claimed = await bookingSchema.findOneAndUpdate(
        {
          _id: booking._id,
          status: "checked_in",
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

        await bookingSchema.updateOne(
          { _id: booking._id, checkOutReminderClaimedAt: claimedAt },
          {
            $set: { checkOutReminderSentAt: new Date() },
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
