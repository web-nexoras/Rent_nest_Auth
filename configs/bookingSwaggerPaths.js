const bookingSwaggerTags = [
  { name: "Public Booking", description: "Guest-facing property, categories, availability, quotes, booking lifecycle, and contact form (no login required)" },
  { name: "Booking Payments", description: "SSLCommerz online payment initialization, validation callbacks, and IPN for bookings" },
  { name: "Admin Bookings & Property", description: "Admin management for property settings, room categories, bookings, maintenance blocks, calendar, stats, and contact messages" },
];

const bookingSwaggerPaths = {
  "/public/property": {
    get: {
      tags: ["Public Booking"],
      summary: "Get public property configuration, fees, policies, and contact info [Cached 60s]",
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
      summary: "Calculate server-side pricing quote (nightly, weekly 7+, monthly 30+)",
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
      summary: "Initialize SSLCommerz payment session for an approved booking",
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: { description: "Gateway URL and transaction ID" } },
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
      summary: "Update property settings, fees, approvalMode, hold hours, policies",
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
      summary: "List and filter bookings",
      responses: { 200: { description: "Paginated bookings" } },
    },
    post: {
      tags: ["Admin Bookings & Property"],
      security: [{ cookieAuth: [] }],
      summary: "Create manual booking as admin",
      responses: { 201: { description: "Manual booking created" } },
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
      summary: "Approve pending booking and start payment hold timer",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: { description: "Booking approved" } },
    },
  },
  "/admin/bookings/{id}/reject": {
    patch: {
      tags: ["Admin Bookings & Property"],
      security: [{ cookieAuth: [] }],
      summary: "Reject booking and release UnitNight slots",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: { description: "Booking rejected" } },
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
};

module.exports = { bookingSwaggerTags, bookingSwaggerPaths };
