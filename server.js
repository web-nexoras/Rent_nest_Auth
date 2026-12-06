require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const router = require("./routes");
const cookieParser = require("cookie-parser");
const dbConfig = require("./configs/dbConfig");
const { errorHandler } = require("./middlewares/errorHandler");
const {
  sendMonthlyRentReminders,
} = require("./helpers/reminders/rentReminderService");
const { seedDemoData } = require("./helpers/units/seedService");
const { expireStaleBookings } = require("./helpers/booking/expireBookings");
const { startCheckOutReminderCron } = require("./cron/checkOutReminderCron");
const { startTenantLeaseExpiryCron } = require("./cron/tenantLeaseExpiryCron");
const { startAutoCompleteBookingsCron } = require("./cron/autoCompleteBookingsCron");

const cors = require("cors");
const PORT = process.env.PORT || 8000;

const app = express();

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

const getAllowedOrigins = () => {
  const defaultOrigin =
    process.env.NODE_ENV === "production" ? "" : "http://localhost:3000";
  return (process.env.CLIENT_URL || defaultOrigin)
    .split(",")
    .map((origin) => {
      try {
        return new URL(origin.trim()).origin;
      } catch {
        return origin.trim().replace(/\/$/, "");
      }
    })
    .filter(Boolean);
};

const isAllowedOrigin = (origin) => {
  try {
    const url = new URL(origin);
    if (["localhost", "127.0.0.1"].includes(url.hostname)) {
      return process.env.NODE_ENV !== "production";
    }
    if (getAllowedOrigins().includes(origin)) return true;
    if (/^rent-nest(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(url.hostname))
      return true;
    if (/^(?:sandbox|securepay)\.sslcommerz\.com$/i.test(url.hostname))
      return true;
    if (process.env.PUBLIC_API_URL) {
      try {
        if (new URL(process.env.PUBLIC_API_URL).origin === origin) return true;
      } catch {
        // ignore invalid PUBLIC_API_URL
      }
    }
    return false;
  } catch {
    return getAllowedOrigins().includes(origin);
  }
};

const isPaymentGatewayCallbackPath = (reqPath = "") =>
  reqPath.includes("/payments/booking/") ||
  reqPath.includes("/payments/subscription/") ||
  reqPath.includes("/payments/ssl/") ||
  reqPath.includes("/payment/subscription/") ||
  reqPath.includes("/payment/ssl/");

app.use(
  cors((req, callback) => {
    const origin = req.header("Origin");
    if (
      isPaymentGatewayCallbackPath(req.path) ||
      !origin ||
      origin === "null" ||
      isAllowedOrigin(origin)
    ) {
      return callback(null, { origin: true, credentials: true });
    }
    const error = new Error("Not allowed by CORS");
    error.statusCode = 403;
    return callback(error);
  }),
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());
app.use(router);

app.use(errorHandler);

const startServer = async () => {
  const isDemo = String(process.env.DEMO_MODE).toLowerCase() === "true";
  if (process.env.NODE_ENV === "production" && isDemo) {
    throw new Error(
      "[STARTUP REFUSED] DEMO_MODE=true is not allowed in NODE_ENV=production. " +
        "Set DEMO_MODE=false (and AUTO_SEED=false) before starting production.",
    );
  }

  if (isDemo) {
    console.warn(
      "\n⚠️  [SECURITY WARNING] DEMO_MODE=true is enabled! Demo sandbox payments and demo seeding are active. Never enable DEMO_MODE=true in real production.\n",
    );
  }

  const connected = await dbConfig();
  if (connected) {
    const shouldAutoSeed =
      String(process.env.AUTO_SEED).toLowerCase() === "true" ||
      String(process.env.DEMO_MODE).toLowerCase() === "true";

    if (shouldAutoSeed) {
      try {
        const seeded = await seedDemoData();
        if (seeded.createdCount > 0 || seeded.updatedCount > 0) {
          console.log(
            `Seeded property "${seeded.property.name}", ${seeded.categories.length} categories, ${seeded.totalUnits} units (created: ${seeded.createdCount}, upgraded: ${seeded.updatedCount})`,
          );
        }
      } catch (err) {
        console.error("Building unit auto-seed check failed:", err.message);
      }
    }

    // 1-minute backup timer to release expired booking holds
    setInterval(() => {
      expireStaleBookings().catch((error) =>
        console.error("Booking expiry job failed:", error.message),
      );
    }, 60 * 1000);

    startCheckOutReminderCron();
    startTenantLeaseExpiryCron();
    startAutoCompleteBookingsCron();

    // Daily scheduler for due and 10th-of-month overdue rent reminders
    let lastRunDate = "";
    const reminderHour = Number(process.env.RENT_REMINDER_HOUR ?? 9);
    setInterval(() => {
      const now = new Date();
      const date = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
      if (now.getHours() !== reminderHour || lastRunDate === date) return;
      lastRunDate = date;
      sendMonthlyRentReminders().catch((error) =>
        console.error("Rent reminder job failed:", error.message),
      );
    }, 60 * 1000);
  }

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
};

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
