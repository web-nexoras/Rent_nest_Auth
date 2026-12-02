const express = require("express");
const router = express.Router();

const allPaymentsRoutes = require("./allPaymentsRoutes.js");
const {
  sslPaymentSuccess,
  sslPaymentIpn,
  sslPaymentFail,
  sslPaymentCancel,
  renderSslSandboxCheckout,
} = require("../../controllers/payments/sslcommerz/sslCallbacks");
const {
  bookingSslSuccess,
  bookingSslIpn,
  bookingSslFail,
  bookingSslCancel,
  renderBookingSandboxCheckout,
} = require("../../controllers/payments/sslcommerz/bookingPaymentController");
const { authMiddleware } = require("../../middlewares/authMiddleware.js");
const { checkActive } = require("../../middlewares/checkActive.js");

// Public SSLCommerz gateway callbacks for rent (invoked without JWT cookies)
router.get("/payment/ssl/sandbox-checkout", renderSslSandboxCheckout);
router.post("/payment/subscription/success", sslPaymentSuccess);
router.get("/payment/subscription/success", sslPaymentSuccess);
router.post("/payment/subscription/fail", sslPaymentFail);
router.get("/payment/subscription/fail", sslPaymentFail);
router.post("/payment/subscription/cancel", sslPaymentCancel);
router.get("/payment/subscription/cancel", sslPaymentCancel);
router.post("/payment/ssl/ipn", sslPaymentIpn);

router.get("/payments/ssl/sandbox-checkout", renderSslSandboxCheckout);
router.post("/payments/subscription/success", sslPaymentSuccess);
router.get("/payments/subscription/success", sslPaymentSuccess);
router.post("/payments/subscription/fail", sslPaymentFail);
router.get("/payments/subscription/fail", sslPaymentFail);
router.post("/payments/subscription/cancel", sslPaymentCancel);
router.get("/payments/subscription/cancel", sslPaymentCancel);
router.post("/payments/ssl/ipn", sslPaymentIpn);

// Public SSLCommerz gateway callbacks for guest bookings
router.get("/payments/booking/sandbox-checkout", renderBookingSandboxCheckout);
router.post("/payments/booking/success", bookingSslSuccess);
router.get("/payments/booking/success", bookingSslSuccess);
router.post("/payments/booking/fail", bookingSslFail);
router.get("/payments/booking/fail", bookingSslFail);
router.post("/payments/booking/cancel", bookingSslCancel);
router.get("/payments/booking/cancel", bookingSslCancel);
router.post("/payments/booking/ipn", bookingSslIpn);

// Authenticated rent payment routes
router.use("/payment", authMiddleware, checkActive, allPaymentsRoutes);

module.exports = router;
