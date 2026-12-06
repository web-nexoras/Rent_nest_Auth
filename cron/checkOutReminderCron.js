const cron = require("node-cron");
const { runCheckOutReminders } = require("../helpers/booking/checkOutReminderService");

const CHECKOUT_REMINDER_SCHEDULE = "* * * * *";

const startCheckOutReminderCron = () => {
  if (process.env.NODE_ENV === "test") return null;

  // Run once during startup so reminders are not delayed until the next minute tick.
  runCheckOutReminders().catch((error) =>
    console.error("Check-out reminder job failed:", error.message),
  );

  return cron.schedule(
    CHECKOUT_REMINDER_SCHEDULE,
    () => {
      runCheckOutReminders().catch((error) =>
        console.error("Check-out reminder job failed:", error.message),
      );
    },
    { timezone: "Asia/Dhaka" },
  );
};

module.exports = { startCheckOutReminderCron, CHECKOUT_REMINDER_SCHEDULE };
