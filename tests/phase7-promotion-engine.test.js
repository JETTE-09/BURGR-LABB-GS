import test from "node:test";
import assert from "node:assert/strict";
import {
  isPromotionEligible,
  calculatePromotionDiscount,
  calculateOrderPromotions
} from "../src/services/promotionEngine.js";

const today = new Date("2026-12-24T12:00:00");

test("checks active status, dates and minimum spend", () => {
  const p = {
    status: "active", startDate: "2026-12-01", endDate: "2026-12-31",
    minimumSpend: 100, discountType: "fixed", discountValue: 10
  };
  assert.equal(isPromotionEligible(p, 100, today), true);
  assert.equal(isPromotionEligible(p, 99, today), false);
  assert.equal(isPromotionEligible({ ...p, status: "draft" }, 200, today), false);
});

test("calculates fixed and percentage discounts with caps", () => {
  assert.equal(calculatePromotionDiscount({
    discountType: "fixed", discountValue: 500
  }, 200), 200);
  assert.equal(calculatePromotionDiscount({
    discountType: "percentage", discountValue: 20
  }, 250), 50);
  assert.equal(calculatePromotionDiscount({
    discountType: "percentage", discountValue: 50, maximumDiscount: 30
  }, 100), 30);
});

test("applies automatic promotions and selected manual promotions", () => {
  const promotions = [
    { id: "a", name: "Auto", status: "active", applicationMode: "automatic",
      discountType: "percentage", discountValue: 10, stackable: true, priority: 2 },
    { id: "b", name: "Manual", status: "active", applicationMode: "manual",
      discountType: "fixed", discountValue: 20, stackable: true, priority: 1 }
  ];
  const result = calculateOrderPromotions(200, promotions, ["b"], today);
  assert.equal(result.subtotal, 200);
  assert.equal(result.discountAmount, 40);
  assert.equal(result.total, 160);
  assert.equal(result.appliedPromotions.length, 2);
});

test("does not stack when either promotion disallows stacking", () => {
  const promotions = [
    { id: "a", status: "active", applicationMode: "automatic",
      discountType: "fixed", discountValue: 20, stackable: false, priority: 2 },
    { id: "b", status: "active", applicationMode: "automatic",
      discountType: "fixed", discountValue: 10, stackable: true, priority: 1 }
  ];
  const result = calculateOrderPromotions(100, promotions, [], today);
  assert.equal(result.discountAmount, 20);
  assert.equal(result.appliedPromotions.length, 1);
});


test("supports promotions available both automatically and manually", () => {
  const promotion = {
    id: "both", status: "active", applicationMode: "both",
    discountType: "fixed", discountValue: 15, stackable: true
  };
  assert.equal(calculateOrderPromotions(100, [promotion], [], today).discountAmount, 15);
  assert.equal(calculateOrderPromotions(100, [promotion], ["both"], today).discountAmount, 15);
});
