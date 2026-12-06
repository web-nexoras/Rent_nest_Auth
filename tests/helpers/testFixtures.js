const propertySchema = require("../../models/propertySchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const contactMessageSchema = require("../../models/contactMessageSchema");
const guestNoteSchema = require("../../models/guestNoteSchema");
const auditLogSchema = require("../../models/auditLogSchema");
const { deriveSafeMonthlyRate } = require("../../helpers/booking/pricing");
const { resetSelfHealThrottle } = require("../../helpers/booking/expireBookings");
const { invalidateCache } = require("../../middlewares/redisCache");
const { invalidatePropertyCache } = require("../../helpers/property/propertyService");

const TEST_FLOORS = [
  { letter: "A", level: 1 },
  { letter: "B", level: 2 },
  { letter: "C", level: 3 },
  { letter: "D", level: 4 },
  { letter: "E", level: 5 },
  { letter: "F", level: 6 },
  { letter: "G", level: 7 },
  { letter: "H", level: 8 },
  { letter: "I", level: 9 },
  { letter: "J", level: 10 },
  { letter: "K", level: 11 },
  { letter: "L", level: 12 },
];

const TEST_PROPERTY_DATA = {
  name: "Test Residence Property",
  slug: "test-residence-property",
  currency: "BDT",
  timezone: "Asia/Dhaka",
  checkInTime: "14:00",
  checkOutTime: "11:00",
  taxPercent: 5,
  serviceChargePercent: 5,
  cleaningFee: 500,
  approvalMode: "instant",
  pendingHoldHours: 24,
  approvedHoldHours: 12,
  paymentHoldMinutes: 30,
  minNights: 1,
  maxNights: 90,
  weeklyThresholdNights: 7,
  fortnightThresholdNights: 15,
  monthlyThresholdNights: 30,
  modules: { longTermRental: true },
  payments: { onlineEnabled: true, offlineInstructions: "Offline bank/cash transfer instructions." },
  contact: {
    email: "concierge@test-residence.test",
    phone: "01700000001",
    whatsapp: "01700000001",
    address: "10 Test Avenue",
    city: "Test City",
    country: "Bangladesh",
  },
};

const TEST_TIERS = [
  {
    slot: 1,
    slug: "corner-family-suite",
    type: "Corner Family Suite",
    tier: "luxury",
    sizeSqft: 1650,
    bedrooms: 3,
    bathrooms: 3,
    maxGuests: 6,
    bedType: "2 King + 1 Queen",
    baseRent: 28000,
    nightlyRate: 2500,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 2500, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      TEST_PROPERTY_DATA,
    ),
    minNights: null,
    view: "South Panoramic View",
    amenities: ["High-Speed Wi-Fi", "Air Conditioning", "Dedicated Covered Parking"],
    description: "Test luxury suite",
  },
  {
    slot: 2,
    slug: "standard-family-residence",
    type: "Standard Family Residence",
    tier: "comfort",
    sizeSqft: 1350,
    bedrooms: 3,
    bathrooms: 2,
    maxGuests: 5,
    bedType: "1 King + 2 Queen",
    baseRent: 22000,
    nightlyRate: 2000,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 2000, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      TEST_PROPERTY_DATA,
    ),
    minNights: null,
    view: "Garden View",
    amenities: ["High-Speed Wi-Fi", "Air Conditioning"],
    description: "Test family suite",
  },
  {
    slot: 3,
    slug: "executive-couple-suite",
    type: "Executive Couple Suite",
    tier: "comfort",
    sizeSqft: 1050,
    bedrooms: 2,
    bathrooms: 2,
    maxGuests: 4,
    bedType: "1 King + 1 Double",
    baseRent: 16500,
    nightlyRate: 1500,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 1500, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      TEST_PROPERTY_DATA,
    ),
    minNights: null,
    view: "Courtyard View",
    amenities: ["High-Speed Wi-Fi", "Air Conditioning"],
    description: "Test couple suite",
  },
  {
    slot: 4,
    slug: "compact-urban-studio",
    type: "Compact Urban Studio",
    tier: "economy",
    sizeSqft: 800,
    bedrooms: 2,
    bathrooms: 1,
    maxGuests: 3,
    bedType: "1 Queen + 1 Single",
    baseRent: 12500,
    nightlyRate: 1200,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 1200, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      TEST_PROPERTY_DATA,
    ),
    minNights: null,
    view: "City View",
    amenities: ["High-Speed Wi-Fi", "Air Conditioning"],
    description: "Test studio",
  },
];

async function seedTestPropertyAndUnits() {
  const property = await propertySchema.findOneAndUpdate(
    { slug: TEST_PROPERTY_DATA.slug },
    { $setOnInsert: TEST_PROPERTY_DATA },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  const categories = [];
  const categoryMap = {};
  for (const tier of TEST_TIERS) {
    const category = await categorySchema.findOneAndUpdate(
      { slug: tier.slug },
      {
        $setOnInsert: {
          property: property._id,
          name: tier.type,
          slug: tier.slug,
          tier: tier.tier,
          description: tier.description,
          images: [],
          amenities: tier.amenities,
          sizeSqft: tier.sizeSqft,
          bedrooms: tier.bedrooms,
          bathrooms: tier.bathrooms,
          maxGuests: tier.maxGuests,
          bedType: tier.bedType,
          nightlyRate: tier.nightlyRate,
          weeklyDiscountPercent: tier.weeklyDiscountPercent,
          fortnightDiscountPercent: tier.fortnightDiscountPercent,
          monthlyRate: tier.monthlyRate,
          minNights: tier.minNights,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
    categories.push(category);
    categoryMap[tier.slug] = category._id;
  }

  const existingUnits = await unitSchema.find({}).lean();
  if (existingUnits.length === 0) {
    const unitDocs = [];
    for (const { letter, level } of TEST_FLOORS) {
      const monthlyPremium = level >= 9 ? 1000 : level >= 5 ? 500 : 0;
      const nightlyPremium = level >= 9 ? 200 : level >= 5 ? 100 : 0;
      for (const tier of TEST_TIERS) {
        unitDocs.push({
          unitNumber: `${letter}-${level}${String(tier.slot).padStart(2, "0")}`,
          property: property._id,
          category: categoryMap[tier.slug],
          floor: `${letter} (Floor ${level})`,
          floorLevel: level,
          view: tier.view,
          isBookable: true,
          nightlyPremium,
          sizeSqft: tier.sizeSqft,
          bedrooms: tier.bedrooms,
          rentAmount: tier.baseRent + monthlyPremium,
          rentDueDay: 5,
          status: "vacant",
          description: tier.description,
        });
      }
    }
    await unitSchema.insertMany(unitDocs);
  }

  invalidatePropertyCache();
  return { property, categories };
}

async function resetTestBookingData() {
  resetSelfHealThrottle();
  await Promise.all([
    unitNightSchema.deleteMany({}),
    bookingPaymentSchema.deleteMany({}),
    bookingSchema.deleteMany({}),
    contactMessageSchema.deleteMany({}),
    guestNoteSchema.deleteMany({}),
    auditLogSchema.deleteMany({}),
  ]);
  await unitSchema.updateMany({ assignedTenant: null }, { $set: { isBookable: true } });
  const result = await seedTestPropertyAndUnits();
  await invalidateCache("*");
  return result;
}

module.exports = {
  TEST_PROPERTY_DATA,
  TEST_TIERS,
  seedTestPropertyAndUnits,
  resetTestBookingData,
};
