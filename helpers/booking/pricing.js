// Server-side authoritative pricing calculator (all BDT values rounded to integers)
const calculateBookingPricing = ({ category, unit = null, property, nights }) => {
  const n = Number(nights);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("Nights must be a positive integer");
  }

  const baseNightlyRate = Math.round(Number(category.nightlyRate || 0));
  const nightlyPremium = Math.round(Number(unit?.nightlyPremium || 0));
  const effectiveNightlyRate = baseNightlyRate + nightlyPremium;

  const weeklyThreshold = Number(property?.weeklyThresholdNights || 7);
  const monthlyThreshold = Number(property?.monthlyThresholdNights || 30);
  const weeklyDiscountPercent = Number(category.weeklyDiscountPercent || 0);
  const monthlyRate = Number(category.monthlyRate || 0);

  const baseSubtotal = Math.round(effectiveNightlyRate * n);
  let rateType = "nightly";
  let subtotal = baseSubtotal;
  let discountAmount = 0;

  if (n >= monthlyThreshold && monthlyRate > 0) {
    rateType = "monthly";
    const monthlyPerNight = monthlyRate / 30;
    subtotal = Math.round(monthlyPerNight * n);
    discountAmount = Math.max(0, baseSubtotal - subtotal);
  } else if (n >= weeklyThreshold && weeklyDiscountPercent > 0) {
    rateType = "weekly";
    discountAmount = Math.round(baseSubtotal * (weeklyDiscountPercent / 100));
    subtotal = Math.max(0, baseSubtotal - discountAmount);
  }

  const cleaningFee = Math.round(Number(property?.cleaningFee || 0));
  const taxableBase = subtotal + cleaningFee;

  const serviceChargePercent = Number(property?.serviceChargePercent || 0);
  const taxPercent = Number(property?.taxPercent || 0);

  const serviceCharge = Math.round(taxableBase * (serviceChargePercent / 100));
  const tax = Math.round(taxableBase * (taxPercent / 100));
  const total = subtotal + cleaningFee + serviceCharge + tax;

  return {
    currency: property?.currency || "BDT",
    baseNightlyRate,
    nightlyPremium,
    effectiveNightlyRate,
    nights: n,
    rateType,
    baseSubtotal,
    discountAmount,
    weeklyDiscountPercent: rateType === "weekly" ? weeklyDiscountPercent : 0,
    subtotal,
    cleaningFee,
    serviceChargePercent,
    serviceCharge,
    taxPercent,
    tax,
    total,
  };
};

module.exports = { calculateBookingPricing };
