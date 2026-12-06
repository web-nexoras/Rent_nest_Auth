# Scheduled jobs

## Guest check-out reminder

The schedule is registered in `checkOutReminderCron.js` and starts from `server.js` only after the database connects.

| File | Responsibility |
| --- | --- |
| `checkOutReminderCron.js` | Runs the worker once at startup and then every minute using `node-cron` (`* * * * *`, `Asia/Dhaka`). |
| `../helpers/booking/checkOutReminderService.js` | Finds checked-in bookings whose property's local check-out date/time has arrived, claims each booking, and sends the reminder once. |
| `../helpers/email/bookingEmails.js` | Builds and sends the guest-facing check-out reminder email. |
| `../models/bookingSchema.js` | Stores private `checkOutReminderSentAt` and `checkOutReminderClaimedAt` fields to prevent duplicates and recover after a failed send. |
| `../controllers/bookings/getAdminBookings.js` | Adds `checkoutDue` to booking rows using the same local date/time rule. |

The worker runs every minute because each property's check-out time can differ. It does not send early: on the check-out date it waits for that property's configured `checkOutTime` (defaults to 11:00); past-due checked-in bookings are handled on the next run. A database claim prevents duplicate emails across concurrent backend instances. Failed deliveries release the claim so a later run can retry.

## Verification

From the backend folder, run `npm test`. The schedule expression can also be checked with `node -e "console.log(require('node-cron').validate('* * * * *'))"`.
