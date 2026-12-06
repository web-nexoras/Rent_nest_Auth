# Rent Nest — Hospitality & Instant Suite Booking Backend API

**Rent Nest** is a domain-driven REST API built with **Node.js, Express 5, MongoDB (Mongoose), Redis (`ioredis`), and SSLCommerz**. It powers the public suite booking storefront, guest stay portal (`/account`), and property administration dashboard (`/admin`).

---

## 1. Core Flows & Capabilities

### A. Owner-Configured Property, Categories & Units (`setup:property`)
The server does **not** seed demo records on boot. Property details, suite categories, and physical units are supplied explicitly by the property owner via the admin API or CLI:

- **Template:** `scripts/setup.template.json`
- **Dry run:** `npm run setup:property -- ./your-property.json`
- **Apply changes:** `npm run setup:property -- ./your-property.json --apply` (pass `--force` to update units that already have bookings)
- **Audit leftover test records (read-only):** `node scripts/listFakeData.js [optional-setup.json]`
- **List legacy pending bookings (read-only):** `npm run list:pending`
- **Approve legacy verified accounts (dry-run by default):** `npm run approve:verified` (`--apply` to update)
- **Export legacy data snapshot before upgrade:** `npm run export:legacy`

### B. Instant Suite Booking & SSLCommerz Flow
1. **No Manual Approval Gate:** Public (`POST /api/v1/public/bookings`) and admin (`POST /api/v1/admin/bookings`) bookings take the instant hold path—holding nights immediately in `approved` status until `expiresAt` (`paymentHoldMinutes`). `Property.approvalMode` is deprecated and ignored. Legacy `approve` and `reject` endpoints operate only on existing `pending` records and return `409` otherwise.
2. **Tiered Length-of-Stay Pricing & Quotes:** Nightly, weekly (`7+`), fortnightly (`15+`), and monthly (`30+`) rates are computed server-side with `calculateBookingPricing` using monotonic tier pricing and optional extra fees/taxes.
3. **SSLCommerz Payment Verification & Ledger:**
   - Guests initiate payment via `POST /api/v1/public/bookings/:code/pay` or extend an active stay via `POST /api/v1/public/bookings/:code/extend`.
   - Callbacks (`/api/v1/payments/booking/{success,fail,cancel,ipn}`) validate transactions against SSLCommerz, create `BookingPayment` ledger records, transition bookings to `confirmed`, send a rich confirmation email (unit, floor, check-in/out time, amount paid, key pickup note, and `/account/bookings/:code` link), and redirect back to the booking status/account view.
4. **Stay Lifecycle & Overdue Attention:**
   - Check-in (`PATCH /api/v1/admin/bookings/:id/check-in`), Check-out (`PATCH /api/v1/admin/bookings/:id/check-out` for `checked_in` or overdue `confirmed` bookings), and Attention Queue (`GET /api/v1/bookings/attention`) surface overdue stays, refunds due, and unpaid holds nearing expiry.
   - Automated scheduled services send guest check-out time emails once (`alerts.checkoutEmailAt`) and notify admin `NOTIFY_EMAIL` once when a stay passes its checkout timestamp (`alerts.overdueAt`; `AUTO_COMPLETE_ENABLED` defaults to `false`).

### C. Self-Service Accounts & Booking-Scoped Maintenance
- **Instant Activation after OTP (`POST /api/v1/auth/verify-otp`):** Verified users immediately receive `approvalStatus: "approved"` and full access to `/account` without manual admin approval.
- **Dual Identifier Sign-In (`POST /api/v1/auth/signin`):** Supports signing in with Email or Phone (`helpers/auth/authUtils.js`).
- **Active Stay Summary (`GET /api/v1/account/stay`):** Returns live current stay, next upcoming stay, overdue flag/minutes, and whether stay-scoped maintenance is unlocked.
- **Stay-Scoped Maintenance (`POST /api/v1/maintenance/create`):** Allowed only when the signed-in user has an active confirmed/checked-in stay covering the current timestamp (otherwise `403`); automatically attaches `unit` and `booking`.

### D. Live Unit Status Matrix & Redis Caching
- **Unit Status Matrix (`GET /api/v1/unit/status-matrix`):** Computes real-time unit state (`available`, `held`, `booked`, `in_stay`, `maintenance`) from `Unit`, `UnitNight`, and `Booking`.
- **Redis Caching Layer (`configs/redisConfig.js` & `middlewares/redisCache.js`):** Transparently falls back to an in-memory TTL store if Redis is unavailable locally.

---

## 2. Domain-Driven Folder Structure

```text
Rent_nest_Auth/
├── configs/
│   ├── cloudinary.js               # Cloudinary configuration
│   ├── dbConfig.js                 # MongoDB Atlas connection
│   ├── redisConfig.js              # ioredis client + automatic memory fallback
│   └── swaggerConfig.js            # OpenAPI 3.0.3 specification (Swagger UI)
├── middlewares/                    # adminOnly, asyncHandler, authMiddleware, checkActive, errorHandler, rateLimit, redisCache
├── models/                         # authSchema, bookingPaymentSchema, bookingSchema, categorySchema,
│                                   # maintenanceSchema, noticeSchema, propertySchema, unitNightSchema, unitSchema
├── helpers/
│   ├── auth/                       # Strict Email/Phone Regex, OTP, JWT & cookies
│   ├── booking/                    # availability, bookingStats, stayService, pricing, extensions, crons
│   ├── email/                      # mailService & booking email templates
│   ├── property/                   # Property lookup & cache helpers
│   ├── sslcommerz/                 # SSLCommerz session init & bookingPaymentService
│   └── ...                         # cloudinary, dates, numbers, pagination, upload
├── controllers/
│   ├── account/                    # getAccountStay
│   ├── auth/                       # SignUp, VerifyOTP, SignIn, Forgot/Reset, Profile
│   ├── bookings/                   # Public/Admin bookings, extensions, payments ledger, attention, calendar
│   ├── categories/                 # Public & Admin category CRUD
│   ├── dashboard/                  # Admin dashboardStats (Booking + BookingPayment)
│   ├── maintenance/                # Booking-scoped Maintenance controllers
│   ├── notice/                     # Property Notices & Comments
│   ├── payments/sslcommerz/        # Booking SSLCommerz callbacks & IPN
│   ├── property/                   # Property settings controllers
│   └── units/                      # Unit CRUD & live Unit/Booking status matrix
├── routes/                         # OpenAPI UI (/api-docs) + domain routers
├── scripts/                        # setupProperty, exportLegacyData, approveAllVerifiedUsers, listPendingBookings, etc.
├── cron/                           # Checkout reminder, expiry, & overdue notification services
├── .env.example
├── package.json
└── server.js
```

---

## 3. Interactive Swagger API Documentation

- **Swagger UI:** `/api-docs` (or `/api/v1/docs`)
- **OpenAPI JSON Spec:** `/api-docs.json`

---

## 4. Key API Endpoints (`BASE_URL=/api/v1`)

| Domain | Endpoint | Controller / Purpose |
| :--- | :--- | :--- |
| **Auth** | `POST /auth/signup`, `POST /auth/verify-otp`, `POST /auth/signin` | Registration, instant-approve OTP, dual email/phone sign-in |
| **Auth** | `GET /auth/get-profile`, `PUT /auth/update-profile` | Account profile (`name`, `phone`, `photoUrl`) |
| **Public** | `GET /public/property`, `GET /public/categories`, `GET /public/units/available` | Public storefront metadata & availability |
| **Bookings** | `POST /public/bookings`, `POST /public/bookings/:code/pay`, `GET /public/bookings/:code` | Instant suite hold, SSLCommerz checkout, status & invoice |
| **Extensions** | `POST /public/bookings/:code/extend/quote`, `POST /public/bookings/:code/extend` | Self-service stay extension quote & hold |
| **Account** | `GET /account/stay`, `GET /bookings/my-bookings`, `GET /bookings/my-bookings/:code` | Live stay countdown/overdue summary & customer bookings |
| **Admin** | `GET /admin`, `GET /admin/bookings`, `GET /admin/calendar`, `GET /bookings/attention` | Dashboard analytics, bookings, calendar, overdue/refund queue |
| **Admin** | `GET /admin/booking-payments`, `PATCH /admin/bookings/:id/{check-in,check-out,mark-paid}` | Booking payment ledger & stay lifecycle actions |
| **Units** | `GET /unit/status-matrix`, `GET /unit/all-unit`, `POST /unit/create`, `PATCH /unit/update/:id` | Live occupancy floor matrix & unit management |
| **Maintenance** | `POST /maintenance/create`, `GET /maintenance/getmy`, `GET /maintenance/getall` | Active-stay-gated requests linked to `booking` & `unit` |
| **Notices** | `GET /notice/getall`, `POST /notice/create`, `GET /notice/single/:id` | Property announcements & comments |

---

## 5. Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (.env)
cp .env.example .env

# 3. Run server in development mode
npm run dev

# 4. Run test suite
npm test
```
