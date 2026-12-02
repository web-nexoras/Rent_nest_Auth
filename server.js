require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const router = require("./routes");
const cookieParser = require("cookie-parser");
const dbConfig = require("./configs/dbConfig");
const { errorHandler } = require("./middlewares/errorHandler");
const { sendMonthlyRentReminders } = require("./helpers/reminders/rentReminderService");
const { seedDemoData } = require("./helpers/units/seedService");
const { expireStaleBookings } = require("./helpers/booking/expireBookings");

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

const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((origin) => {
    try {
      return new URL(origin.trim()).origin;
    } catch {
      return origin.trim().replace(/\/$/, "");
    }
  })
  .filter(Boolean);

const isAllowedOrigin = (origin) => {
  if (allowedOrigins.includes(origin)) return true;

  // Allow local frontend dev servers on their usual ports and preview builds
  // deployed under this Vercel project; production origins remain explicit above.
  try {
    const url = new URL(origin);
    if (["localhost", "127.0.0.1"].includes(url.hostname)) return true;
    return /^rent-nest(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(url.hostname);
  } catch {
    return false;
  }
};

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || origin === "null" || isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      const error = new Error("Not allowed by CORS");
      error.statusCode = 403;
      return callback(error);
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());
app.use(router);

app.use(errorHandler);

const startServer = async () => {
  const connected = await dbConfig();
  if (connected) {
    // Auto-seed default property, 4 categories, and 48 building units (A-101 to L-1204)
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

    // 1-minute backup timer to release expired booking holds
    setInterval(() => {
      expireStaleBookings().catch((error) =>
        console.error("Booking expiry job failed:", error.message),
      );
    }, 60 * 1000);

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
