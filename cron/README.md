# Scheduled jobs

## Residential tenant lease expiry

| File | Responsibility |
| --- | --- |
| `tenantLeaseExpiryCron.js` | Runs every hour in `Asia/Dhaka` and starts one expiry pass at backend startup. |
| `../helpers/tenants/expireTenantLeases.js` | Clears both the tenant's `assignedUnit` and the unit's `assignedTenant` once the 30-day lease ends. Existing assignments without an expiry receive one 30-day migration window. |
| `../helpers/tenants/extendTenantLease.js` | Adds 30 days after an admin-verified or SSLCommerz-verified rent payment for the tenant's currently assigned unit. |
| `../models/authSchema.js` | Stores `leaseExpiresAt` on the tenant account. |

Approvals and new assignments start a 30-day period. Each verified renewal extends from the later of the current expiry and the verification time. The job runs only after the database connection is ready.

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
