const baseUrl = process.env.BASE_URL || "/api/v1";

const swaggerSpec = {
  openapi: "3.0.3",
  info: {
    title: "Rent Nest — Stay & Property Booking API",
    version: "2.0.0",
    description:
      "REST API for **Rent Nest** featuring Redis read-through caching, Dual Identifier Auth (Email or Phone), Unit & Category Inventory, Instant-Hold Bookings, SSLCommerz Online Payment Gateway, Stay Extension, Maintenance, Notices, and Automated Check-out/Overdue Alerts.",
    contact: {
      name: "Rent Nest Engineering",
    },
  },
  servers: [
    {
      url: baseUrl,
      description: "API Base Path (Relative — works on any host/port)",
    },
    {
      url: `http://localhost:${process.env.PORT || 5000}${baseUrl}`,
      description: "Local Development Server",
    },
  ],
  tags: [
    { name: "Health", description: "Server & database readiness checks" },
    {
      name: "Auth & Profile",
      description:
        "Sign up, OTP, Email/Phone Sign in, Password Reset & Profile",
    },
    {
      name: "Dashboard",
      description: "Admin Booking & Occupancy Analytics",
    },
    {
      name: "Units",
      description: "Unit Status Matrix & Unit CRUD",
    },
    {
      name: "Maintenance",
      description: "Repair Tickets & Status Tracking tied to active stays",
    },
    {
      name: "Notices",
      description: "Building Announcements & Resident Comments",
    },
    { name: "Public Booking", description: "Guest-facing property, categories, availability, quotes, booking lifecycle, and contact form (no login required)" },
    { name: "Booking Payments", description: "SSLCommerz online payment initialization, validation callbacks, and IPN for bookings" },
    { name: "Admin Bookings & Property", description: "Admin management for property settings, room categories, bookings, booking payments, maintenance blocks, calendar, stats, and contact messages" },
  ],
  components: {
    securitySchemes: {
      cookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "accTkn",
        description:
          "HTTP-only JWT access token cookie set automatically by `/auth/signin`",
      },
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: false },
          message: {
            type: "string",
            example: "Validation or authorization error message",
          },
        },
      },
      SignInRequest: {
        type: "object",
        required: ["identifier", "password"],
        properties: {
          identifier: {
            type: "string",
            example: "01712345678",
            description:
              "Valid Email address OR Phone number (013-019XXXXXXXX / +8801XXXXXXXXX)",
          },
          password: {
            type: "string",
            minLength: 6,
            example: "password123",
            description: "Minimum 6 characters required",
          },
        },
      },
      SignUpRequest: {
        type: "object",
        required: ["name", "email", "phone", "password"],
        properties: {
          name: {
            type: "string",
            minLength: 3,
            maxLength: 25,
            example: "Rahim Uddin",
          },
          email: {
            type: "string",
            format: "email",
            example: "rahim@gmail.com",
          },
          phone: { type: "string", example: "01712345678" },
          password: { type: "string", minLength: 6, example: "secret123" },
        },
      },
    },
  },
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "API & MongoDB health check",
        responses: {
          200: { description: "API and Database are healthy" },
          503: { description: "Database disconnected" },
        },
      },
    },
    "/auth/signup": {
      post: {
        tags: ["Auth & Profile"],
        summary:
          "Register a new tenant account & start sending a 4-digit OTP email (Page: SignupPage.jsx)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SignUpRequest" },
            },
          },
        },
        responses: {
          201: { description: "Account created; verification email is being sent asynchronously" },
          400: {
            description:
              "Validation failed (strict email/phone regex or password < 6 chars)",
          },
          409: { description: "Email or phone already exists" },
        },
      },
    },
    "/auth/verify-otp": {
      post: {
        tags: ["Auth & Profile"],
        summary: "Verify 4-digit email OTP (Page: VerifyOtpPage.jsx)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email", "otp"],
                properties: {
                  email: { type: "string", example: "rahim@gmail.com" },
                  otp: { type: "string", example: "1234" },
                },
              },
            },
          },
        },
        responses: {
          200: { description: "Email verified" },
          400: { description: "Invalid or expired OTP" },
        },
      },
    },
    "/auth/resend-otp": {
      post: {
        tags: ["Auth & Profile"],
        summary: "Resend 4-digit verification OTP (Page: VerifyOtpPage.jsx)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email"],
                properties: { email: { type: "string" } },
              },
            },
          },
        },
        responses: { 200: { description: "OTP resent" } },
      },
    },
    "/auth/signin": {
      post: {
        tags: ["Auth & Profile"],
        summary:
          "Sign in using Email OR Phone Number + 6-char password (Page: LoginPage.jsx)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SignInRequest" },
            },
          },
        },
        responses: {
          200: {
            description:
              "Sets HTTP-only cookies (accTkn, refTkn) and returns user object",
          },
          400: {
            description:
              "Invalid email/phone format or password < 6 characters",
          },
          401: { description: "Invalid credentials" },
          403: { description: "Email unverified or account inactive" },
        },
      },
    },
    "/auth/forget-password": {
      post: {
        tags: ["Auth & Profile"],
        summary:
          "Send password reset link to email (Page: ForgotPasswordPage.jsx)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email"],
                properties: { email: { type: "string" } },
              },
            },
          },
        },
        responses: {
          200: { description: "Reset email dispatched if account exists" },
        },
      },
    },
    "/auth/reset-password/{token}": {
      patch: {
        tags: ["Auth & Profile"],
        summary: "Reset password with token (Page: ResetPasswordPage.jsx)",
        parameters: [
          {
            name: "token",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["password"],
                properties: { password: { type: "string", minLength: 6 } },
              },
            },
          },
        },
        responses: { 200: { description: "Password reset successful" } },
      },
    },
    "/auth/refresh-token": {
      post: {
        tags: ["Auth & Profile"],
        summary:
          "Silently rotate access token using refTkn cookie (Client: lib/axios.js)",
        responses: { 200: { description: "Access token refreshed" } },
      },
    },
    "/auth/log-out": {
      post: {
        tags: ["Auth & Profile"],
        security: [{ cookieAuth: [] }],
        summary: "Clear auth cookies & sign out (Component: Sidebar / Topbar)",
        responses: { 200: { description: "Logged out" } },
      },
    },
    "/auth/get-profile": {
      get: {
        tags: ["Auth & Profile"],
        security: [{ cookieAuth: [] }],
        summary:
          "Get current authenticated user profile & assigned unit (Page: ProfilePage.jsx)",
        responses: { 200: { description: "Current user profile" } },
      },
    },
    "/auth/update-profile": {
      put: {
        tags: ["Auth & Profile"],
        security: [{ cookieAuth: [] }],
        summary: "Update own profile & avatar image",
        requestBody: {
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  phone: { type: "string" },
                  profileImage: { type: "string", format: "binary" },
                },
              },
            },
          },
        },
        responses: { 200: { description: "Profile updated" } },
      },
    },
    "/admin": {
      get: {
        tags: ["Dashboard"],
        security: [{ cookieAuth: [] }],
        summary: "Admin Dashboard KPIs, Booking Revenue & Occupancy Stats [Redis Cached]",
        responses: { 200: { description: "Admin dashboard metrics" } },
      },
    },
    "/unit/seed-building": {
      post: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary: "Deprecated in production (returns 410; use setup:property CLI or create units manually)",
        responses: { 410: { description: "Demo seeding disabled in production" } },
      },
    },
    "/unit/status-matrix": {
      get: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary:
          "Live Flat & Payment Status Matrix (Vacant, Paid, Pending, Due, Overdue past 10th) [Redis Cached] (Page: AdminDashboardPage.jsx / AdminUnitsPage.jsx)",
        parameters: [
          {
            name: "month",
            in: "query",
            schema: { type: "string", example: "2026-11" },
          },
        ],
        responses: {
          200: { description: "Full building unit matrix and summary counts" },
        },
      },
    },
    "/unit/all-unit": {
      get: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary:
          "Paginated list of rental units [Redis Cached] (Page: AdminUnitsPage.jsx)",
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", default: 12 },
          },
          {
            name: "status",
            in: "query",
            schema: { type: "string", enum: ["vacant", "occupied"] },
          },
          { name: "search", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Paginated units" } },
      },
    },
    "/unit/create": {
      post: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary:
          "Create a new rental unit with up to 3 photos (Page: AdminUnitsPage.jsx)",
        responses: { 201: { description: "Unit created" } },
      },
    },
    "/unit/update-unit/{id}": {
      patch: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary:
          "Update unit specifications, fixed rent, or photos (Page: AdminUnitsPage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 200: { description: "Unit updated" } },
      },
    },
    "/unit/del-unit/{id}": {
      delete: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary: "Delete a vacant unit (Page: AdminUnitsPage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 200: { description: "Unit deleted" } },
      },
    },
    "/unit/single-unit/{id}": {
      get: {
        tags: ["Units"],
        security: [{ cookieAuth: [] }],
        summary: "Get a unit by ID for an active stay guest or admin",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Unit details" }, 404: { description: "Unit not found" } },
      },
    },
    "/account/stay": {
      get: {
        tags: ["Auth & Profile"],
        security: [{ cookieAuth: [] }],
        summary: "Get authenticated customer's stays grouped as current, upcoming, past plus active feature flags",
        responses: { 200: { description: "Account stay summary" } },
      },
    },
    "/bookings/attention": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List overdue, refund_due, and unpaid near-expiry bookings needing admin attention",
        responses: { 200: { description: "Attention bookings" } },
      },
    },
    "/admin/booking-payments": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List BookingPayment transactions with filters",
        parameters: [
          { name: "status", in: "query", schema: { type: "string" } },
          { name: "method", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Paginated booking payment list" } },
      },
    },
    "/maintenance/create": {
      post: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary:
          "Submit maintenance ticket with up to 3 photos (Page: TenantMaintenancePage.jsx)",
        responses: { 201: { description: "Maintenance ticket created" } },
      },
    },
    "/maintenance/getmy": {
      get: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary:
          "Get tenant's maintenance tickets [Redis Cached] (Page: TenantMaintenancePage.jsx)",
        responses: { 200: { description: "Tenant maintenance tickets" } },
      },
    },
    "/maintenance/getall": {
      get: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary:
          "Admin list all maintenance tickets [Redis Cached] (Page: AdminMaintenancePage.jsx)",
        responses: { 200: { description: "All maintenance requests" } },
      },
    },
    "/maintenance/single/{id}": {
      get: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary: "Get a maintenance request detail for its tenant",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Maintenance request details" }, 404: { description: "Request not found" } },
      },
    },
    "/maintenance/update/{id}": {
      patch: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary:
          "Update maintenance status (pending / in-progress / resolved) (Page: AdminMaintenancePage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 200: { description: "Status updated" } },
      },
    },
    "/maintenance/del/{id}": {
      delete: {
        tags: ["Maintenance"],
        security: [{ cookieAuth: [] }],
        summary:
          "Delete/cancel a maintenance ticket (Page: AdminMaintenancePage.jsx / TenantMaintenancePage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 200: { description: "Maintenance ticket deleted" } },
      },
    },
    "/notice/getall": {
      get: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "List building notices [Redis Cached] (Page: NoticesPage.jsx)",
        responses: { 200: { description: "Paginated notices" } },
      },
    },
    "/notice/single/{id}": {
      get: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary:
          "Get single notice with comments [Redis Cached] (Page: NoticeDetailPage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 200: { description: "Notice details" } },
      },
    },
    "/notice/update/{id}": {
      patch: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "Update a building notice (admin only)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Notice updated" } },
      },
    },
    "/notice/del/{id}": {
      delete: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "Delete a building notice (admin only)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Notice deleted" } },
      },
    },
    "/notice/create": {
      post: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "Publish a new building notice (Page: NoticesPage.jsx)",
        responses: { 201: { description: "Notice published" } },
      },
    },
    "/notice/comment/{id}": {
      post: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "Add comment on a notice (Page: NoticeDetailPage.jsx)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: { 201: { description: "Comment added" } },
      },
    },
    "/notice/del-comment/{id}/{commentId}": {
      delete: {
        tags: ["Notices"],
        security: [{ cookieAuth: [] }],
        summary: "Delete own comment or moderate a notice comment",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "commentId", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: { 200: { description: "Comment deleted" } },
      },
    },
    "/public/property": {
      get: {
        tags: ["Public Booking"],
        summary: "Get public property configuration, fees, thresholds, modules, payment settings, policies, and contact info",
        responses: { 200: { description: "Property settings" } },
      },
    },
    "/public/categories": {
      get: {
        tags: ["Public Booking"],
        summary: "List active apartment categories (excludes internal tier) [Cached 60s]",
        responses: { 200: { description: "Active categories list" } },
      },
    },
    "/public/categories/{slug}": {
      get: {
        tags: ["Public Booking"],
        summary: "Get single active category with bookable units [Cached 60s]",
        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Category detail and units" }, 404: { description: "Not found" } },
      },
    },
    "/public/availability": {
      get: {
        tags: ["Public Booking"],
        summary: "Search live unit availability, full unitStatuses grid, and per-category statusCounts (no cache)",
        parameters: [
          { name: "checkIn", in: "query", required: true, schema: { type: "string", example: "2027-01-10" } },
          { name: "checkOut", in: "query", required: true, schema: { type: "string", example: "2027-01-13" } },
          { name: "guests", in: "query", schema: { type: "integer", default: 1 } },
          { name: "category", in: "query", schema: { type: "string" } },
          { name: "floor", in: "query", schema: { type: "string" } },
        ],
        responses: {
          200: {
            description: "Available units, calculated quotes, unitStatuses[] grid across all active-category units, and per-category statusCounts { available, held, booked, unavailable, total }",
          },
        },
      },
    },
    "/public/units/{id}/calendar": {
      get: {
        tags: ["Public Booking"],
        summary: "Get per-day unit availability calendar (available/held/booked/unavailable)",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "from", in: "query", schema: { type: "string" } },
          { name: "to", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Daily calendar statuses" } },
      },
    },
    "/public/quote": {
      post: {
        tags: ["Public Booking"],
        summary: "Calculate server-side pricing quote (nightly, weekly 7+, fortnightly 15+, monthly 30+)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["checkIn", "checkOut"],
                properties: {
                  unitId: { type: "string" },
                  categorySlug: { type: "string" },
                  checkIn: { type: "string", example: "2027-01-10" },
                  checkOut: { type: "string", example: "2027-01-17" },
                  adults: { type: "integer", default: 2 },
                  children: { type: "integer", default: 0 },
                },
              },
            },
          },
        },
        responses: { 200: { description: "Server-computed pricing quote" } },
      },
    },
    "/public/bookings": {
      post: {
        tags: ["Public Booking"],
        summary: "Create guest booking request (atomic double-booking lock on UnitNight)",
        responses: { 201: { description: "Booking created" }, 409: { description: "Dates conflict / already occupied" } },
      },
    },
    "/public/bookings/lookup": {
      post: {
        tags: ["Public Booking"],
        summary: "Look up booking by code + guest email or phone",
        responses: { 200: { description: "Booking details" }, 404: { description: "Not found or mismatch" } },
      },
    },
    "/public/bookings/{code}/status": {
      get: {
        tags: ["Public Booking"],
        summary: "Fetch sanitized booking status and payment summary using a signed status token",
        parameters: [
          { name: "code", in: "path", required: true, schema: { type: "string" } },
          { name: "token", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: { 200: { description: "Booking details and payments summary" }, 404: { description: "Not found or invalid token" } },
      },
    },
    "/public/bookings/{code}/cancel": {
      post: {
        tags: ["Public Booking"],
        summary: "Guest cancel booking (verifies email/phone and releases UnitNight slots)",
        parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Booking cancelled" } },
      },
    },
    "/public/bookings/{code}/invoice": {
      get: {
        tags: ["Public Booking"],
        summary: "Get structured booking invoice data (requires email or phone query param)",
        parameters: [
          { name: "code", in: "path", required: true, schema: { type: "string" } },
          { name: "email", in: "query", schema: { type: "string" } },
          { name: "phone", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Invoice payload" } },
      },
    },
    "/public/bookings/{code}/pay": {
      post: {
        tags: ["Booking Payments"],
        summary: "Initialize SSLCommerz payment session for an approved booking (returns 409 with offlineInstructions when onlineEnabled is false)",
        parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          200: { description: "Gateway URL and transaction ID" },
          409: { description: "Online payments disabled (offlineInstructions returned) or booking not payable" },
        },
      },
    },
    "/public/my-bookings": {
      get: {
        tags: ["Public Booking"],
        security: [{ cookieAuth: [] }],
        summary: "List the signed-in tenant's bookings and signed status tokens",
        responses: { 200: { description: "Bookings associated with the tenant account" } },
      },
    },
    "/public/contact": {
      post: {
        tags: ["Public Booking"],
        summary: "Submit public contact/inquiry message",
        responses: { 201: { description: "Message submitted" } },
      },
    },
    "/payments/booking/success": {
      post: {
        tags: ["Booking Payments"],
        summary: "SSLCommerz booking success callback (server-validates val_id, amount, tran_id, currency)",
        responses: { 302: { description: "Redirects to frontend booking status page" } },
      },
    },
    "/payments/booking/ipn": {
      post: {
        tags: ["Booking Payments"],
        summary: "Dedicated SSLCommerz booking IPN webhook (idempotent JSON response)",
        responses: { 200: { description: "IPN processed" } },
      },
    },
    "/public/bookings/{code}/extend/quote": {
      post: {
        tags: ["Public Booking"],
        summary: "Quote stay extension pricing for confirmed/checked_in booking",
        parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Extension quote breakdown with newTotal and amountDue" } },
      },
    },
    "/public/bookings/{code}/extend": {
      post: {
        tags: ["Public Booking"],
        summary: "Request stay extension and hold extra nights for paymentHoldMinutes",
        parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
        responses: { 201: { description: "Pending extension created" }, 409: { description: "Dates conflict or non-extendable status" } },
      },
    },
    "/public/bookings/{code}/extensions/{extensionId}/pay": {
      post: {
        tags: ["Booking Payments"],
        summary: "Initialize SSLCommerz payment session for a pending stay extension",
        parameters: [
          { name: "code", in: "path", required: true, schema: { type: "string" } },
          { name: "extensionId", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: { 200: { description: "SSLCommerz gatewayUrl and paymentId" } },
      },
    },
    "/payments/booking/fail": {
      post: {
        tags: ["Booking Payments"],
        summary: "SSLCommerz booking failure callback (keeps booking approved for retry)",
        responses: { 302: { description: "Redirects to frontend with failed status" } },
      },
    },
    "/payments/booking/cancel": {
      post: {
        tags: ["Booking Payments"],
        summary: "SSLCommerz booking cancellation callback",
        responses: { 302: { description: "Redirects to frontend with cancelled status" } },
      },
    },
    "/admin/property": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get full property settings",
        responses: { 200: { description: "Property settings" } },
      },
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Update property settings, fees, hold windows, modules, payments, policies (approvalMode deprecated & ignored)",
        responses: { 200: { description: "Updated property settings" } },
      },
    },
    "/admin/categories": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List all categories (including inactive and internal tier)",
        responses: { 200: { description: "Categories list" } },
      },
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Create room category with optional images",
        responses: { 201: { description: "Category created" } },
      },
    },
    "/admin/categories/{id}": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get single category by ID or slug",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Category details" } },
      },
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Update category details and images",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Category updated" } },
      },
      delete: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Delete category (when no units are assigned)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Category deleted" } },
      },
    },
    "/admin/bookings": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List and filter bookings; includes checkoutDue after the property's local checkout time",
        responses: { 200: { description: "Paginated bookings" } },
      },
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Create manual booking as admin",
        responses: { 201: { description: "Manual booking created" } },
      },
    },
    "/admin/bookings/attention": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List overstay, no-show, and refund-due bookings requiring admin attention",
        responses: { 200: { description: "Attention bookings grouped by category" } },
      },
    },
    "/admin/bookings/stats": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get booking occupancy rate, revenue, status breakdown, and category metrics",
        parameters: [
          { name: "from", in: "query", schema: { type: "string" } },
          { name: "to", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Booking analytics" } },
      },
    },
    "/admin/bookings/{id}": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get booking detail by ID or code",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Booking details" } },
      },
    },
    "/admin/bookings/{id}/invoice": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get booking invoice JSON for admin",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Booking invoice" } },
      },
    },
    "/admin/bookings/{id}/approve": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Legacy-only: approve an existing pending booking (409 for any other status)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Legacy pending booking approved" }, 409: { description: "Booking is not pending" } },
      },
    },
    "/admin/bookings/{id}/reject": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Legacy-only: reject an existing pending booking and release nights (409 for any other status)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Legacy pending booking rejected" }, 409: { description: "Booking is not pending" } },
      },
    },
    "/admin/bookings/{id}/cancel": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Cancel booking as admin (marks refund_due if paid) and release nights",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Booking cancelled" } },
      },
    },
    "/admin/bookings/{id}/check-in": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Check in a confirmed booking",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Checked in" } },
      },
    },
    "/admin/bookings/{id}/check-out": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Check out a checked-in booking and mark completed",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Checked out" } },
      },
    },
    "/admin/bookings/{id}/mark-paid": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Manually mark booking paid and confirm reservation",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Marked paid and confirmed" } },
      },
    },
    "/admin/bookings/{id}/extend": {
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Extend a confirmed/checked-in booking (with optional markPaid { method, reference })",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Extension confirmed" }, 201: { description: "Extension pending payment" }, 409: { description: "Conflict" } },
      },
    },
    "/bookings/{id}/extend": {
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Alias for extending a confirmed/checked-in booking as admin",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Extension confirmed" }, 201: { description: "Extension pending payment" }, 409: { description: "Conflict" } },
      },
    },
    "/admin/blocks": {
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Create maintenance block dates for a unit",
        responses: { 201: { description: "Maintenance block created" } },
      },
      delete: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Remove maintenance block dates for a unit",
        responses: { 200: { description: "Maintenance block removed" } },
      },
    },
    "/admin/calendar": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get building-wide occupancy calendar matrix",
        responses: { 200: { description: "Building calendar matrix" } },
      },
    },
    "/admin/contact-messages": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List guest contact messages",
        responses: { 200: { description: "Contact messages" } },
      },
    },
    "/admin/contact-messages/{id}": {
      patch: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Update contact message status/admin note",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Message updated" } },
      },
    },
    "/guests": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "List aggregated guests with stay stats (adminOnly)",
        responses: { 200: { description: "Paginated guest list" } },
      },
    },
    "/guests/{key}/history": {
      get: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Get single guest stay history and admin note",
        parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Guest summary, note, and bookings" } },
      },
    },
    "/guests/{key}/note": {
      put: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Create or update admin note for guest key",
        parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Guest note saved" } },
      },
    },
    "/guests/{key}/anonymize": {
      post: {
        tags: ["Admin Bookings & Property"],
        security: [{ cookieAuth: [] }],
        summary: "Anonymize final-status bookings for guest (blocked with 409 if active bookings exist)",
        parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        responses: { 200: { description: "Guest anonymized" }, 409: { description: "Active bookings prevent anonymization" } },
      },
    },
  },
};

module.exports = { swaggerSpec };