const bookingSchema = require("../../models/bookingSchema");
const bookingEmails = require("../email/bookingEmails");
const { invalidateCache } = require("../../middlewares/redisCache");
const { getZonedDateTimeUtcMs } = require("./dates");

let inFlightLifecycleRun = null;

/**
 * Converts (checkOut date string + property checkOutTime) in the property's IANA timezone
 * into a UTC epoch timestamp (ms).
 */
const getCheckOutDeadlineUtcMs = ({ checkOut, checkOutTime = "11:00", timezone = "Asia/Dhaka" }) =>
  getZonedDateTimeUtcMs({
    dateStr: checkOut,
    timeStr: checkOutTime,
    timezone,
    fallbackTime: "11:00",
  });

const getAdminAlertEmail = (property) =>
  (process.env.NOTIFY_EMAIL || property?.contact?.email || "").trim();

const getGraceHours = () => {
  const parsed = Number(process.env.AUTO_COMPLETE_GRACE_HOURS ?? 2);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 2;
};

// Defaults to false so overdue bookings stay flagged until admin Check-out.
const isAutoCompleteEnabled = () =>
  String(process.env.AUTO_COMPLETE_ENABLED ?? "false").toLowerCase() === "true";

const runAutoCompleteAndAlerts = async ({ now = new Date() } = {}) => {
  if (inFlightLifecycleRun) return inFlightLifecycleRun;

  inFlightLifecycleRun = (async () => {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const nowDate = new Date(nowMs);
    const graceMs = getGraceHours() * 60 * 60 * 1000;
    const autoComplete = isAutoCompleteEnabled();

    const candidates = await bookingSchema
      .find({ status: { $in: ["checked_in", "confirmed"] } })
      .populate("property", "name timezone checkOutTime contact")
      .populate("unit", "unitNumber floor")
      .lean();

    let overdueAlerted = 0;
    let overstayAlerted = 0;
    let noShowAlerted = 0;
    let autoCompleted = 0;

    for (const booking of candidates) {
      const deadlineMs = getCheckOutDeadlineUtcMs({
        checkOut: booking.checkOut,
        checkOutTime: booking.property?.checkOutTime,
        timezone: booking.property?.timezone,
      });
      if (deadlineMs === null) continue;

      const graceDeadlineMs = deadlineMs + graceMs;

      // 1. Overdue admin alert: any confirmed or checked_in booking past check-out datetime
      if (nowMs > deadlineMs && !booking.alerts?.overdueAt) {
        const alertSet = { "alerts.overdueAt": nowDate };
        if (booking.status === "checked_in" && !booking.alerts?.overstayAt) {
          alertSet["alerts.overstayAt"] = nowDate;
        }
        const claimed = await bookingSchema.findOneAndUpdate(
          {
            _id: booking._id,
            status: { $in: ["confirmed", "checked_in"] },
            "alerts.overdueAt": null,
          },
          { $set: alertSet },
          { returnDocument: "after" },
        );
        if (claimed) {
          const adminEmail = getAdminAlertEmail(booking.property);
          let delivered = false;
          if (adminEmail) {
            try {
              delivered = await bookingEmails.sendBookingOverstayAlertEmail({
                booking: claimed,
                unit: booking.unit,
                property: booking.property,
                adminEmail,
              });
            } catch {
              delivered = false;
            }
          }
          if (!delivered && adminEmail) {
            const rollback = { "alerts.overdueAt": null };
            if (alertSet["alerts.overstayAt"]) rollback["alerts.overstayAt"] = null;
            await bookingSchema.updateOne(
              { _id: booking._id, "alerts.overdueAt": nowDate },
              { $set: rollback },
            );
          } else {
            overdueAlerted += 1;
            if (booking.status === "checked_in") overstayAlerted += 1;
          }
        }
      }

      if (booking.status === "checked_in") {
        // 2a. Auto-complete only checked_in bookings after grace period when explicitly enabled
        if (autoComplete && nowMs >= graceDeadlineMs) {
          const completed = await bookingSchema.findOneAndUpdate(
            { _id: booking._id, status: "checked_in" },
            {
              $set: {
                status: "completed",
                completedAt: nowDate,
              },
              $push: {
                statusHistory: {
                  status: "completed",
                  note: "Auto-completed after check-out grace period elapsed",
                  actor: "system",
                  at: nowDate,
                },
              },
            },
            { returnDocument: "after" },
          );
          if (completed) {
            autoCompleted += 1;
          }
        }
      } else if (booking.status === "confirmed") {
        // 2b. Optional no-show marker after grace (does not change booking status)
        if (nowMs >= graceDeadlineMs && !booking.alerts?.noShowAt) {
          const claimed = await bookingSchema.findOneAndUpdate(
            { _id: booking._id, status: "confirmed", "alerts.noShowAt": null },
            { $set: { "alerts.noShowAt": nowDate } },
            { returnDocument: "after" },
          );
          if (claimed) {
            const adminEmail = getAdminAlertEmail(booking.property);
            let delivered = false;
            if (adminEmail) {
              try {
                delivered = await bookingEmails.sendBookingNoShowAlertEmail({
                  booking: claimed,
                  unit: booking.unit,
                  property: booking.property,
                  adminEmail,
                });
              } catch {
                delivered = false;
              }
            }
            if (!delivered && adminEmail) {
              await bookingSchema.updateOne(
                { _id: booking._id, "alerts.noShowAt": nowDate },
                { $set: { "alerts.noShowAt": null } },
              );
            } else {
              noShowAlerted += 1;
            }
          }
        }
      }
    }

    if (autoCompleted > 0 || overdueAlerted > 0 || overstayAlerted > 0 || noShowAlerted > 0) {
      await invalidateCache("admin", "units", "public");
    }

    return {
      examinedCount: candidates.length,
      overdueAlerted,
      overstayAlerted,
      noShowAlerted,
      autoCompleted,
    };
  })().finally(() => {
    inFlightLifecycleRun = null;
  });

  return inFlightLifecycleRun;
};

module.exports = {
  getCheckOutDeadlineUtcMs,
  getGraceHours,
  isAutoCompleteEnabled,
  runAutoCompleteAndAlerts,
};
