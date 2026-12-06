const cron = require("node-cron");
const { runAutoCompleteAndAlerts } = require("../helpers/booking/bookingLifecycleCronService");

const AUTO_COMPLETE_BOOKINGS_SCHEDULE = "*/15 * * * *";
let scheduledTask = null;

const startAutoCompleteBookingsCron = () => {
  if (process.env.NODE_ENV === "test") return null;
  if (scheduledTask) return scheduledTask;

  runAutoCompleteAndAlerts().catch((error) =>
    console.error("Booking auto-complete & alerts job failed:", error.message),
  );

  scheduledTask = cron.schedule(
    AUTO_COMPLETE_BOOKINGS_SCHEDULE,
    () => {
      runAutoCompleteAndAlerts().catch((error) =>
        console.error("Booking auto-complete & alerts job failed:", error.message),
      );
    },
    { timezone: "Asia/Dhaka" },
  );

  return scheduledTask;
};

module.exports = {
  startAutoCompleteBookingsCron,
  AUTO_COMPLETE_BOOKINGS_SCHEDULE,
};
