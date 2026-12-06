const bookingSchema = require("../../models/bookingSchema");
const bookingEmails = require("../email/bookingEmails");
const { invalidateCache } = require("../../middlewares/redisCache");

let inFlightLifecycleRun = null;

const TIME_FORMAT_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_FORMAT_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

const getZonedDateTimeParts = (date, timezone) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const lookup = {};
  for (const part of parts) {
    if (part.type !== "literal") lookup[part.type] = Number(part.value);
  }
  return lookup;
};

/**
 * Converts (checkOut date string + property checkOutTime) in the property's IANA timezone
 * into a UTC epoch timestamp (ms).
 */
const getCheckOutDeadlineUtcMs = ({ checkOut, checkOutTime = "11:00", timezone = "Asia/Dhaka" }) => {
  const dateMatch = DATE_FORMAT_REGEX.exec(String(checkOut || "").trim());
  if (!dateMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const cleanTime = TIME_FORMAT_REGEX.test(checkOutTime || "") ? checkOutTime : "11:00";
  const [hour, minute] = cleanTime.split(":").map(Number);

  const tz = timezone || "Asia/Dhaka";
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  const resolveInZone = (zoneName) => {
    const parts = getZonedDateTimeParts(new Date(targetAsUtcMs), zoneName);
    const zonedAsUtcMs = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour === 24 ? 0 : parts.hour,
      parts.minute,
      0,
      0,
    );
    let candidate = targetAsUtcMs - (zonedAsUtcMs - targetAsUtcMs);

    // Second pass corrects any offset shift across a DST transition
    const checkParts = getZonedDateTimeParts(new Date(candidate), zoneName);
    const checkAsUtcMs = Date.UTC(
      checkParts.year,
      checkParts.month - 1,
      checkParts.day,
      checkParts.hour === 24 ? 0 : checkParts.hour,
      checkParts.minute,
      0,
      0,
    );
    candidate -= checkAsUtcMs - targetAsUtcMs;
    return candidate;
  };

  try {
    return resolveInZone(tz);
  } catch {
    return resolveInZone("Asia/Dhaka");
  }
};

const getAdminAlertEmail = (property) =>
  (process.env.NOTIFY_EMAIL || property?.contact?.email || "").trim();

const getGraceHours = () => {
  const parsed = Number(process.env.AUTO_COMPLETE_GRACE_HOURS ?? 2);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 2;
};

const isAutoCompleteEnabled = () =>
  String(process.env.AUTO_COMPLETE_ENABLED ?? "true").toLowerCase() !== "false";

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

      if (booking.status === "checked_in") {
        // 2a. Overstay alert: checked_in past checkout time in property timezone
        if (nowMs > deadlineMs && !booking.alerts?.overstayAt) {
          const claimed = await bookingSchema.findOneAndUpdate(
            { _id: booking._id, status: "checked_in", "alerts.overstayAt": null },
            { $set: { "alerts.overstayAt": nowDate } },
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
              await bookingSchema.updateOne(
                { _id: booking._id, "alerts.overstayAt": nowDate },
                { $set: { "alerts.overstayAt": null } },
              );
            } else {
              overstayAlerted += 1;
            }
          }
        }

        // 2b. Auto-complete checked_in bookings past checkout time + grace (never deletes UnitNight rows)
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
        // 2c. No-show alert: confirmed booking never checked in past checkout time + grace (status stays confirmed)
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

    if (autoCompleted > 0 || overstayAlerted > 0 || noShowAlerted > 0) {
      await invalidateCache("admin", "units", "public");
    }

    return {
      examinedCount: candidates.length,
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
