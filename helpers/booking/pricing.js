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
  const fortnightThreshold = Number(property?.fortnightThresholdNights || 15);
  const monthlyThreshold = Number(property?.monthlyThresholdNights || 30);
  const weeklyDiscountPercent = Number(category.weeklyDiscountPercent || 0);
  const fortnightDiscountPercent = Number(category.fortnightDiscountPercent || 0);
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
  } else if (n >= fortnightThreshold && fortnightDiscountPercent > 0) {
    rateType = "fortnightly";
    discountAmount = Math.round(baseSubtotal * (fortnightDiscountPercent / 100));
    subtotal = Math.max(0, baseSubtotal - discountAmount);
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
    fortnightDiscountPercent: rateType === "fortnightly" ? fortnightDiscountPercent : 0,
    subtotal,
    cleaningFee,
    serviceChargePercent,
    serviceCharge,
    taxPercent,
    tax,
    total,
  };
};

// Check that total(n+1) >= total(n) for every valid stay length 1..property.maxNights (premium = 0, fees included)
const checkPricingMonotonic = (category, property) => {
  const maxNights = Math.max(2, Number(property?.maxNights || 90));
  const currency = property?.currency || "BDT";
  let prev = calculateBookingPricing({ category, unit: null, property, nights: 1 });

  for (let n = 1; n < maxNights; n += 1) {
    const next = calculateBookingPricing({ category, unit: null, property, nights: n + 1 });
    if (next.total < prev.total) {
      return {
        ok: false,
        n,
        nextN: n + 1,
        prevTotal: prev.total,
        nextTotal: next.total,
        message: `Non-monotonic pricing for "${category?.name || category?.slug || "category"}": stay of ${n + 1} nights (${next.total} ${currency}) costs less than ${n} nights (${prev.total} ${currency})`,
      };
    }
    prev = next;
  }

  return { ok: true };
};

const assertPricingMonotonic = (category, property) => {
  const result = checkPricingMonotonic(category, property);
  if (!result.ok) {
    const err = new Error(result.message);
    err.statusCode = 400;
    err.details = result;
    throw err;
  }
  return result;
};

// Derive a safe 30-night monthlyRate (~14% target discount rounded up to nearest 100) passing the monotonic guard
const deriveSafeMonthlyRate = (category, property) => {
  const nightlyRate = Math.round(Number(category?.nightlyRate || 0));
  if (nightlyRate <= 0) return 0;

  const monthlyThreshold = Number(property?.monthlyThresholdNights || 30);
  const preMonthlyNights = Math.max(1, monthlyThreshold - 1);
  const preMonthlyCategory = { ...category, monthlyRate: 0 };
  const preMonthlyPricing = calculateBookingPricing({
    category: preMonthlyCategory,
    unit: null,
    property,
    nights: preMonthlyNights,
  });

  // Target ~14% off 30 nights, floored by the pre-monthly stay subtotal scaled to 30 nights so total(m) >= total(m-1)
  const targetDiscounted = nightlyRate * 30 * 0.86;
  const monotonicFloorPer30 = Math.ceil((preMonthlyPricing.subtotal * 30) / monthlyThreshold);
  let candidate = Math.ceil(Math.max(targetDiscounted, monotonicFloorPer30) / 100) * 100;

  for (let i = 0; i < 100; i += 1) {
    if (checkPricingMonotonic({ ...category, monthlyRate: candidate }, property).ok) {
      return candidate;
    }
    candidate += 100;
  }

  return candidate;
};

module.exports = {
  calculateBookingPricing,
  checkPricingMonotonic,
  assertPricingMonotonic,
  deriveSafeMonthlyRate,
};
