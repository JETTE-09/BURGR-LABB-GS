import { calculateOrderPromotions, calculateVoucherDiscount } from "./promotionEngine.js";

const roundMoney = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
const DEFAULT_TAX_CONFIG = Object.freeze({
  taxRegime: "non_vat",
  vatRate: 0.12,
  priceTaxInclusive: true,
  percentageTaxRate: null
});

function normalizeRate(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return number > 1 ? number / 100 : number;
}

export function normalizeTaxConfig(config = {}) {
  const taxRegime = ["vat_registered", "non_vat", "bmbe"].includes(config.taxRegime)
    ? config.taxRegime : DEFAULT_TAX_CONFIG.taxRegime;
  return {
    taxRegime,
    vatRate: normalizeRate(config.vatRate, DEFAULT_TAX_CONFIG.vatRate),
    priceTaxInclusive: config.priceTaxInclusive !== false,
    percentageTaxRate: config.percentageTaxRate === null || config.percentageTaxRate === undefined ||
      config.percentageTaxRate === ""
      ? null : normalizeRate(config.percentageTaxRate, 0)
  };
}

export function calculateOrderTax(items = [], taxConfig = {}) {
  const config = normalizeTaxConfig(taxConfig);
  let vatableSales = 0;
  let vatExemptSales = 0;
  let zeroRatedSales = 0;
  let nonVatSales = 0;
  let outputVat = 0;

  for (const item of items) {
    const amount = roundMoney(Math.max(0, Number(item.net_amount ?? item.netAmount ?? 0)));
    const taxClass = String(
      item.taxClass || item.taxStatus || item.vatStatus ||
      (config.taxRegime === "vat_registered" ? "vatable" : "non_vat")
    ).trim().toLowerCase().replace(/[\s-]+/g, "_");

    if (config.taxRegime !== "vat_registered") {
      nonVatSales = roundMoney(nonVatSales + amount);
      continue;
    }
    if (["vat_exempt", "exempt", "non_vat", "senior_exempt", "pwd_exempt"].includes(taxClass)) {
      vatExemptSales = roundMoney(vatExemptSales + amount);
      continue;
    }
    if (["zero_rated", "zero_rate", "zero"].includes(taxClass)) {
      zeroRatedSales = roundMoney(zeroRatedSales + amount);
      continue;
    }

    const base = config.priceTaxInclusive
      ? roundMoney(amount / (1 + config.vatRate))
      : amount;
    const vat = config.priceTaxInclusive
      ? roundMoney(amount - base)
      : roundMoney(base * config.vatRate);
    vatableSales = roundMoney(vatableSales + base);
    outputVat = roundMoney(outputVat + vat);
  }

  const percentageTaxBase = config.taxRegime === "non_vat" ? nonVatSales : 0;
  const percentageTaxAmount = config.taxRegime === "non_vat" &&
    config.percentageTaxRate !== null
    ? roundMoney(percentageTaxBase * config.percentageTaxRate)
    : null;
  const customerTaxAmount = config.taxRegime === "vat_registered" &&
    !config.priceTaxInclusive ? outputVat : 0;

  return {
    taxCalculationVersion: 1,
    taxRegime: config.taxRegime,
    priceTaxInclusive: config.priceTaxInclusive,
    vatRate: config.taxRegime === "vat_registered" ? config.vatRate : 0,
    vatableSales,
    vatExemptSales,
    zeroRatedSales,
    nonVatSales,
    outputVat,
    customerTaxAmount,
    percentageTaxBase,
    percentageTaxRate: config.percentageTaxRate,
    percentageTaxAmount,
    totalTaxLiability: percentageTaxAmount === null
      ? outputVat : roundMoney(outputVat + percentageTaxAmount)
  };
}

function allocateAcrossLines(amount, balances) {
  const total = roundMoney(balances.reduce((sum, value) => sum + value, 0));
  const allocations = balances.map(() => 0);
  if (amount <= 0 || total <= 0) return allocations;
  const target = roundMoney(Math.min(amount, total));
  let allocated = 0;
  balances.forEach((balance, index) => {
    const share = index === balances.length - 1
      ? roundMoney(target - allocated)
      : roundMoney(target * balance / total);
    allocations[index] = roundMoney(Math.min(balance, Math.max(0, share)));
    allocated = roundMoney(allocated + allocations[index]);
  });
  return allocations;
}

export function calculateOrderPricing({
  items = [],
  promotions = [],
  selectedPromotionIds = [],
  voucher = null,
  channel = "",
  guestId = "",
  now = new Date(),
  taxConfig = {},
  deliveryFee = 0,
  serviceCharge = 0,
  tips = 0
} = {}) {
  const grossLines = items.map(item =>
    roundMoney(Math.max(0, Number(item.price || 0) * Number(item.quantity || 0)))
  );
  const grossAmount = roundMoney(grossLines.reduce((sum, value) => sum + value, 0));
  const promotionResult = calculateOrderPromotions(
    grossAmount, promotions, selectedPromotionIds, now,
    { channel, orderType: channel, guestId, items }
  );
  const promotionLineDiscounts = Array.isArray(promotionResult.lineDiscounts) &&
    promotionResult.lineDiscounts.length === items.length
    ? promotionResult.lineDiscounts
    : allocateAcrossLines(promotionResult.discountAmount, grossLines);
  const afterPromotion = grossLines.map((value, index) =>
    roundMoney(Math.max(0, value - Number(promotionLineDiscounts[index] || 0)))
  );
  const voucherDiscount = voucher
    ? roundMoney(Math.min(promotionResult.total, calculateVoucherDiscount(voucher, promotionResult.total)))
    : 0;
  const voucherLineDiscounts = allocateAcrossLines(voucherDiscount, afterPromotion);

  const lineItems = items.map((item, index) => {
    const promoDiscount = roundMoney(promotionLineDiscounts[index] || 0);
    const voucherLineDiscount = roundMoney(voucherLineDiscounts[index] || 0);
    const discount = roundMoney(promoDiscount + voucherLineDiscount);
    const netAmount = roundMoney(Math.max(0, grossLines[index] - discount));
    const taxClass = item.taxClass || item.taxStatus || item.vatStatus || null;
    const lineTax = calculateOrderTax([{ ...item, taxClass, net_amount: netAmount }], taxConfig);
    const netRevenueAmount = roundMoney(netAmount -
      (lineTax.priceTaxInclusive ? lineTax.outputVat : 0));
    return {
      ...item,
      gross_amount: grossLines[index],
      promo_discount: promoDiscount,
      voucher_discount: voucherLineDiscount,
      discount_amount: discount,
      net_amount: netAmount,
      netRevenueAmount,
      taxClass: taxClass || (normalizeTaxConfig(taxConfig).taxRegime === "vat_registered" ? "vatable" : "non_vat"),
      tax_amount: lineTax.outputVat,
      customer_tax_amount: lineTax.customerTaxAmount
    };
  });

  const discountAmount = roundMoney(
    promotionResult.discountAmount + voucherDiscount
  );
  const netCustomerSubtotal = roundMoney(
    lineItems.reduce((sum, item) => sum + item.net_amount, 0)
  );
  const taxBreakdown = calculateOrderTax(lineItems, taxConfig);
  const feeTotal = roundMoney(
    Math.max(0, Number(deliveryFee || 0)) +
    Math.max(0, Number(serviceCharge || 0)) +
    Math.max(0, Number(tips || 0))
  );
  const amountDue = roundMoney(netCustomerSubtotal + taxBreakdown.customerTaxAmount + feeTotal);
  const netRevenue = roundMoney(netCustomerSubtotal -
    (taxBreakdown.priceTaxInclusive ? taxBreakdown.outputVat : 0));
  const configSnapshot = normalizeTaxConfig(taxConfig);

  return {
    grossAmount,
    subtotal: grossAmount,
    promoDiscount: roundMoney(promotionResult.discountAmount),
    voucherDiscount,
    discountAmount,
    discountBreakdown: {
      promotionDiscount: roundMoney(promotionResult.discountAmount),
      voucherDiscount,
      statutoryDiscount: 0,
      totalDiscount: discountAmount,
      appliedPromotions: promotionResult.appliedPromotions
    },
    appliedPromotions: promotionResult.appliedPromotions,
    lineItems,
    netCustomerSubtotal,
    netAmount: netCustomerSubtotal,
    netRevenue,
    taxBreakdown,
    taxConfigSnapshot: configSnapshot,
    customerTaxAmount: taxBreakdown.customerTaxAmount,
    deliveryFee: roundMoney(deliveryFee),
    serviceCharge: roundMoney(serviceCharge),
    tips: roundMoney(tips),
    amountDue,
    total: amountDue
  };
}

export { DEFAULT_TAX_CONFIG };
