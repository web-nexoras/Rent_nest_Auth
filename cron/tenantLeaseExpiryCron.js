const cron = require("node-cron");
const { expireTenantLeases } = require("../helpers/tenants/expireTenantLeases");

const TENANT_LEASE_EXPIRY_SCHEDULE = "0 * * * *";

const startTenantLeaseExpiryCron = () => {
  if (process.env.NODE_ENV === "test") return null;

  expireTenantLeases().catch((error) =>
    console.error("Tenant lease expiry job failed:", error.message),
  );

  return cron.schedule(
    TENANT_LEASE_EXPIRY_SCHEDULE,
    () => expireTenantLeases().catch((error) =>
      console.error("Tenant lease expiry job failed:", error.message),
    ),
    { timezone: "Asia/Dhaka" },
  );
};

module.exports = { startTenantLeaseExpiryCron, TENANT_LEASE_EXPIRY_SCHEDULE };
