import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateOrderPricing, calculateOrderTax } from "../src/services/orderPricing.js";

test("promotion discounts are allocated only to eligible POS lines and vouchers reconcile", () => {
  const items = [
    { id: "burger", name: "Burger", price: 100, quantity: 1 },
    { id: "fries", name: "Fries", price: 50, quantity: 1 }
  ];
  const promotions = [{
    id: "burger-ten", name: "Burger 10% off", status: "active",
    applicationMode: "automatic", discountType: "percentage",
    discountValue: 10, productIds: ["burger"], stackable: true
  }];
  const pricing = calculateOrderPricing({
    items, promotions, voucher: { discountType: "fixed", discountValue: 5 },
    taxConfig: { taxRegime: "non_vat" }
  });
  assert.equal(pricing.grossAmount, 150);
  assert.equal(pricing.promoDiscount, 10);
  assert.equal(pricing.voucherDiscount, 5);
  assert.equal(pricing.discountAmount, 15);
  assert.equal(pricing.lineItems[0].promo_discount, 10);
  assert.equal(pricing.lineItems[1].promo_discount, 0);
  assert.equal(pricing.lineItems.reduce((sum, line) => sum + line.discount_amount, 0), 15);
  assert.equal(pricing.netCustomerSubtotal, 135);
  assert.equal(pricing.amountDue, 135);
});

test("VAT-inclusive menu prices extract output VAT after discounts without adding it twice", () => {
  const pricing = calculateOrderPricing({
    items: [{ id: "burger", price: 112, quantity: 1 }],
    promotions: [{
      id: "ten-off", status: "active", applicationMode: "automatic",
      discountType: "percentage", discountValue: 10, stackable: true
    }],
    taxConfig: {
      taxRegime: "vat_registered", vatRate: 0.12, priceTaxInclusive: true
    }
  });
  assert.equal(pricing.discountAmount, 11.2);
  assert.equal(pricing.netCustomerSubtotal, 100.8);
  assert.equal(pricing.taxBreakdown.vatableSales, 90);
  assert.equal(pricing.taxBreakdown.outputVat, 10.8);
  assert.equal(pricing.customerTaxAmount, 0);
  assert.equal(pricing.amountDue, 100.8);
  assert.equal(pricing.netRevenue, 90);
});

test("VAT-exclusive prices add VAT to the amount due while preserving net revenue", () => {
  const pricing = calculateOrderPricing({
    items: [{ id: "burger", price: 100, quantity: 1 }],
    taxConfig: {
      taxRegime: "vat_registered", vatRate: 0.12, priceTaxInclusive: false
    }
  });
  assert.equal(pricing.taxBreakdown.vatableSales, 100);
  assert.equal(pricing.taxBreakdown.outputVat, 12);
  assert.equal(pricing.customerTaxAmount, 12);
  assert.equal(pricing.netRevenue, 100);
  assert.equal(pricing.amountDue, 112);
});

test("VAT-exempt and zero-rated lines remain outside the output VAT base", () => {
  const tax = calculateOrderTax([
    { id: "meal", net_amount: 100, taxClass: "VATable" },
    { id: "exempt", net_amount: 50, taxClass: "VAT-Exempt" },
    { id: "zero", net_amount: 20, taxClass: "Zero-Rated" }
  ], { taxRegime: "vat_registered", vatRate: 0.12, priceTaxInclusive: true });
  assert.equal(tax.vatableSales, 89.29);
  assert.equal(tax.outputVat, 10.71);
  assert.equal(tax.vatExemptSales, 50);
  assert.equal(tax.zeroRatedSales, 20);
});

test("non-VAT percentage tax is reported as business liability, not added to customer due", () => {
  const pricing = calculateOrderPricing({
    items: [{ id: "burger", price: 100, quantity: 1 }],
    taxConfig: { taxRegime: "non_vat", percentageTaxRate: 0.03 }
  });
  assert.equal(pricing.taxBreakdown.outputVat, 0);
  assert.equal(pricing.taxBreakdown.percentageTaxBase, 100);
  assert.equal(pricing.taxBreakdown.percentageTaxAmount, 3);
  assert.equal(pricing.customerTaxAmount, 0);
  assert.equal(pricing.amountDue, 100);
});
