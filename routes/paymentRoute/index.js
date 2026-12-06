const express = require("express");
const router = express.Router();

const { bookingSslSuccess } = require("../../controllers/payments/sslcommerz/bookingSslSuccess");
const { bookingSslIpn } = require("../../controllers/payments/sslcommerz/bookingSslIpn");
const { bookingSslFail } = require("../../controllers/payments/sslcommerz/bookingSslFail");
const { bookingSslCancel } = require("../../controllers/payments/sslcommerz/bookingSslCancel");

// Public SSLCommerz gateway callbacks for guest bookings
router.post("/payments/booking/success", bookingSslSuccess);
router.get("/payments/booking/success", bookingSslSuccess);
router.post("/payments/booking/fail", bookingSslFail);
router.get("/payments/booking/fail", bookingSslFail);
router.post("/payments/booking/cancel", bookingSslCancel);
router.get("/payments/booking/cancel", bookingSslCancel);
router.post("/payments/booking/ipn", bookingSslIpn);

module.exports = router;
