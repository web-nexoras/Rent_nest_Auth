const paymentSchema = require("../../models/paymentSchema");
const authSchema = require("../../models/authSchema");
const unitSchema = require("../../models/unitSchema");
const { verifySslGatewayPayload } = require("./sslCommerzService");
const { sendNoticeEmail } = require("../email/mailService");
const { invalidateCache } = require("../../middlewares/redisCache");
const { extendTenantLease } = require("../tenants/extendTenantLease");

const findPaymentFromCallback = async (data = {}) => {
  const tranId = data.tran_id || data.transactionId;
  const paymentId = data.value_a || data.paymentId;

  if (tranId) {
    const byTran = await paymentSchema.findOne({ transactionId: tranId });
    if (byTran) return byTran;
  }
  if (paymentId) {
    const byId = await paymentSchema.findById(paymentId);
    if (byId) return byId;
  }
  return null;
};

const verifyAndSettleRentPayment = async ({ data = {} }) => {
  const payment = await findPaymentFromCallback(data);
  if (!payment) {
    return { ok: false, statusCode: 404, reason: "Payment record not found" };
  }

  const verification = await verifySslGatewayPayload({
    data,
    expectedTranId: payment.transactionId,
    expectedAmount: payment.amount,
    expectedCurrency: "BDT",
  });

  if (!verification.ok) {
    return { ok: false, statusCode: 400, reason: verification.reason, payment };
  }

  if (payment.status === "verified") {
    return { ok: true, alreadyProcessed: true, payment };
  }

  const validation = verification.validation;
  const gatewayDetails = {
    valId: validation.val_id || data.val_id,
    bankTranId: validation.bank_tran_id || data.bank_tran_id || payment.transactionId,
    cardType: validation.card_type || data.card_type || "SSLCommerz Online",
    cardIssuer: validation.card_issuer || data.card_issuer || "SSLCommerz Gateway",
    storeAmount: Number(validation.store_amount || data.store_amount || payment.amount),
  };

  // Atomically claim the pending -> verified transition so concurrent success + IPN callbacks never double-extend leases
  const claimed = await paymentSchema.findOneAndUpdate(
    { _id: payment._id, status: { $ne: "verified" } },
    {
      $set: {
        status: "verified",
        verifiedAt: new Date(),
        paymentMethod: "SSLCommerz",
        gatewayDetails,
      },
    },
    { returnDocument: "after" },
  );

  if (!claimed) {
    const existingVerified = await paymentSchema.findById(payment._id);
    return { ok: true, alreadyProcessed: true, payment: existingVerified || payment };
  }

  await extendTenantLease(claimed.tenant, claimed.unit);
  await invalidateCache("admin", "units", "payments", "tenant");

  const [tenant, unit] = await Promise.all([
    authSchema.findById(claimed.tenant).select("name email"),
    unitSchema.findById(claimed.unit).select("unitNumber"),
  ]);

  if (tenant?.email) {
    try {
      await sendNoticeEmail({
        email: tenant.email,
        subject: `Official Rent Receipt for ${claimed.month} (SSLCommerz)`,
        title: "Online Rent Payment Verified",
        message: `Hello ${tenant.name}, your online rent payment via SSLCommerz has been verified automatically.`,
        details: {
          Receipt: `RN-${claimed._id}`,
          Unit: unit?.unitNumber || "",
          Month: claimed.month,
          "Amount Paid": `${claimed.amount} BDT`,
          Gateway: `SSLCommerz (${claimed.gatewayDetails.cardType})`,
          "Transaction ID": claimed.transactionId,
          Status: "Verified & Paid",
        },
      });
    } catch (err) {
      console.error("SSL receipt email failed:", err.message);
    }
  }

  return { ok: true, alreadyProcessed: false, payment: claimed };
};

module.exports = {
  findPaymentFromCallback,
  verifyAndSettleRentPayment,
};
