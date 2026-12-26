import test from "node:test";
import assert from "node:assert/strict";
import { normalizePosLineSelections, validatePosCheckAllocations, calculatePosProductAvailability } from "../src/services/posOrderDomain.js";

test("modifier groups support bounded multi-select choices with server-authoritative prices", () => {
  const result = normalizePosLineSelections({
    id: "burger", name: "Burger",
    modifierGroups: [{ id: "cheese", name: "Cheese", minSelections: 1, maxSelections: 2,
      options: [{ name: "Cheddar", priceDelta: 12 }, { name: "Swiss", priceDelta: 15 }] }]
  }, { choices: { cheese: [{ name: "Cheddar", priceDelta: 999 }, { name: "Swiss" }] } });
  assert.equal(result.modifierDelta, 27);
  assert.deepEqual(result.modifierRows.map(row => row.name), ["Cheddar", "Swiss"]);
});

test("modifier selection enforces required choices, cardinality and configured values", () => {
  const product = { id: "burger", name: "Burger", modifierGroups: [
    { id: "doneness", name: "Doneness", required: true, options: [{ name: "Medium" }, { name: "Well Done" }] }
  ] };
  assert.throws(() => normalizePosLineSelections(product, {}), /Choose between 1 and 1/);
  assert.throws(() => normalizePosLineSelections(product, { choices: { doneness: [{ name: "Raw" }] } }), /unrecognized/);
  assert.throws(() => normalizePosLineSelections(product, { choices: { doneness: [{ name: "Medium" }, { name: "Well Done" }] } }), /Choose between 1 and 1/);
});

test("add-on quantities obey configured maximums and authoritative prices", () => {
  const product = { id: "burger", name: "Burger", addOnGroups: [
    { id: "extras", options: [{ name: "Patty", price: 45, maxQuantity: 2 }] }
  ] };
  assert.equal(normalizePosLineSelections(product, { extras: { Patty: { quantity: 2, price: 1 } } }).addOnTotal, 90);
  assert.throws(() => normalizePosLineSelections(product, { extras: { Patty: { quantity: 3 } } }), /exceeds its configured limit/);
});

test("split-check allocations must assign every original unit exactly once", () => {
  const lines = [{ id: "burger-line", quantity: 2 }, { id: "drink-line", quantity: 1 }];
  assert.deepEqual(validatePosCheckAllocations(lines, [
    { lineId: "burger-line", quantity: 1, checkId: "A" },
    { lineId: "burger-line", quantity: 1, checkId: "B" },
    { lineId: "drink-line", quantity: 1, checkId: "A" }
  ]), ["A", "B"]);
  assert.throws(() => validatePosCheckAllocations(lines, [
    { lineId: "burger-line", quantity: 1, checkId: "A" }
  ]), /assigned exactly once/);
  assert.throws(() => validatePosCheckAllocations(lines, [
    { lineId: "burger-line", quantity: 3, checkId: "A" },
    { lineId: "drink-line", quantity: 1, checkId: "A" }
  ]), /exceed/);
});

import { buildPosSplitCheckPlan, buildPosCheckPaymentPlan } from "../src/services/posOrderDomain.js";

test("split-check plan allocates snapshotted line prices and prorates discounts exactly", () => {
  const plan = buildPosSplitCheckPlan([
    { id: "burger", quantity: 2, price: 100 },
    { id: "fries", quantity: 1, price: 50 }
  ], [
    { lineId: "burger", quantity: 1, checkId: "A" },
    { lineId: "burger", quantity: 1, checkId: "B" },
    { lineId: "fries", quantity: 1, checkId: "A" }
  ], 15);
  assert.equal(plan.subtotal, 250);
  assert.equal(plan.discountAmount, 15);
  assert.equal(plan.total, 235);
  assert.equal(plan.checks.reduce((sum, check) => sum + check.total, 0), 235);
  assert.deepEqual(plan.checks.map(check => check.checkId), ["A", "B"]);
  assert.equal(plan.checks.reduce((sum, check) => sum + check.discountAmount, 0), 15);
});

test("split-check plan rejects invalid prices and discounts", () => {
  assert.throws(() => buildPosSplitCheckPlan(
    [{ id: "x", quantity: 1, price: -1 }],
    [{ lineId: "x", quantity: 1, checkId: "A" }], 0
  ), /invalid snapshotted unit price/);
  assert.throws(() => buildPosSplitCheckPlan(
    [{ id: "x", quantity: 1, price: 10 }],
    [{ lineId: "x", quantity: 1, checkId: "A" }], 11
  ), /discount is invalid/);
});


test("split-check allocation trims identifiers and prices against normalized check IDs", () => {
  const plan = buildPosSplitCheckPlan(
    [{ id: " burger ", quantity: 1, price: 100 }],
    [{ lineId: " burger ", quantity: 1, checkId: " A " }],
    0
  );
  assert.deepEqual(plan.checks.map(check => check.checkId), ["A"]);
  assert.equal(plan.checks[0].total, 100);
});

test("split-check allocation rejects duplicate original line identifiers", () => {
  assert.throws(() => validatePosCheckAllocations(
    [{ id: "same", quantity: 1 }, { productId: "same", quantity: 1 }],
    [{ lineId: "same", quantity: 2, checkId: "A" }]
  ), /duplicate line identifiers/);
});

test("split-check allocation rejects duplicate line/check rows instead of double-counting", () => {
  assert.throws(() => validatePosCheckAllocations(
    [{ id: "burger", quantity: 2 }],
    [
      { lineId: "burger", quantity: 1, checkId: "A" },
      { lineId: "burger", quantity: 1, checkId: " A " }
    ]
  ), /repeats the same order line and check/);
});

test("split-check allocation rejects blank and unknown normalized identifiers", () => {
  const lines = [{ id: "burger", quantity: 1 }];
  assert.throws(() => validatePosCheckAllocations(lines, [
    { lineId: "burger", quantity: 1, checkId: "   " }
  ]), /positive whole-number quantity/);
  assert.throws(() => validatePosCheckAllocations(lines, [
    { lineId: "other", quantity: 1, checkId: "A" }
  ]), /unknown order line/);
});


test("split-check payments support partial settlement and exact remaining balances", () => {
  const plan = buildPosCheckPaymentPlan(
    [{ checkId: "A", total: 150 }, { checkId: "B", total: 100 }],
    [
      { paymentId: "cash-1", checkId: "A", amountApplied: 50 },
      { paymentId: "wallet-1", checkId: "A", amountApplied: 100 },
      { paymentId: "cash-2", checkId: "B", amountApplied: 40 }
    ]
  );
  assert.equal(plan.total, 250);
  assert.equal(plan.totalPaid, 190);
  assert.equal(plan.balanceDue, 60);
  assert.deepEqual(plan.checks.map(check => check.paymentStatus), ["paid", "partially_paid"]);
  assert.deepEqual(plan.checks.map(check => check.balanceDue), [0, 60]);
});

test("split-check payments allow one tender to be allocated across different checks", () => {
  const plan = buildPosCheckPaymentPlan(
    [{ checkId: "A", total: 60 }, { checkId: "B", total: 40 }],
    [
      { paymentId: "combined-card", checkId: "A", amountApplied: 60 },
      { paymentId: "combined-card", checkId: "B", amountApplied: 40 }
    ]
  );
  assert.equal(plan.totalPaid, 100);
  assert.equal(plan.balanceDue, 0);
  assert.ok(plan.checks.every(check => check.paymentStatus === "paid"));
});

test("split-check payments reject unknown checks, duplicates and overpayment", () => {
  const checks = [{ checkId: "A", total: 100 }];
  assert.throws(() => buildPosCheckPaymentPlan(checks, [
    { paymentId: "p1", checkId: "missing", amountApplied: 10 }
  ]), /unknown split check/);
  assert.throws(() => buildPosCheckPaymentPlan(checks, [
    { paymentId: "p1", checkId: "A", amountApplied: 40 },
    { paymentId: "p1", checkId: " A ", amountApplied: 10 }
  ]), /more than once/);
  assert.throws(() => buildPosCheckPaymentPlan(checks, [
    { paymentId: "p1", checkId: "A", amountApplied: 101 }
  ]), /exceed the amount due/);
});

test("split-check payment plan rejects invalid check and tender amounts", () => {
  assert.throws(() => buildPosCheckPaymentPlan([{ checkId: "A", total: -1 }]), /invalid or duplicate check/);
  assert.throws(() => buildPosCheckPaymentPlan([{ checkId: "A", total: 100 }], [
    { paymentId: "", checkId: "A", amountApplied: 10 }
  ]), /payment ID and a positive applied amount/);
});


test("split checks distinguish separate lines for the same menu product", () => {
  const plan = buildPosSplitCheckPlan([
    { lineId: "burger_1", productId: "burger", quantity: 1, price: 100 },
    { lineId: "burger_2", productId: "burger", quantity: 1, price: 120 }
  ], [
    { lineId: "burger_1", quantity: 1, checkId: "A" },
    { lineId: "burger_2", quantity: 1, checkId: "B" }
  ], 0);
  assert.deepEqual(plan.checks.map(check => check.total), [100, 120]);
});


test("split-check payment planning carries forward prior captured payments", () => {
  const plan = buildPosCheckPaymentPlan(
    [
      { checkId: "A", total: 100, paidAmount: 35 },
      { checkId: "B", total: 80, paidAmount: 0 }
    ],
    [
      { paymentId: "payment-next", checkId: "A", amountApplied: 25 },
      { paymentId: "payment-next", checkId: "B", amountApplied: 20 }
    ]
  );
  assert.equal(plan.total, 180);
  assert.equal(plan.totalPaid, 80);
  assert.equal(plan.balanceDue, 100);
  assert.deepEqual(plan.checks.map(check => check.paidAmount), [60, 20]);
  assert.deepEqual(plan.checks.map(check => check.balanceDue), [40, 60]);
  assert.deepEqual(plan.checks.map(check => check.paymentStatus), ["partially_paid", "partially_paid"]);
});

test("split-check payment planning rejects corrupt existing paid balances", () => {
  assert.throws(() => buildPosCheckPaymentPlan(
    [{ checkId: "A", total: 50, paidAmount: 51 }]
  ), /invalid existing paid amount/);
});


test("POS availability includes prepared sub-recipe stock and aggregates duplicate recipe lines", () => {
  const result = calculatePosProductAvailability({
    stockMode: "made_to_order",
    recipe: [
      { ingredientId: "patty-batch", ingredientName: "Prepared patties", quantity: 1 },
      { ingredientId: "patty-batch", ingredientName: "Prepared patties", quantity: 0.5 },
      { ingredientId: "bun", ingredientName: "Buns", quantity: 1 }
    ]
  }, [
    { id: "patty-batch", recordType: "sub_recipe", stockOnHand: 9, unit: "pcs" },
    { id: "bun", recordType: "raw_material", stockOnHand: 20, unit: "pcs" }
  ]);
  assert.equal(result.available, 6);
  assert.equal(result.reason, "");
});

test("POS availability reports the limiting ingredient when stock is exhausted", () => {
  const result = calculatePosProductAvailability({
    stockMode: "made_to_order",
    recipe: [{ ingredientId: "lettuce", ingredientName: "Lettuce", quantity: 0.05 }]
  }, [{ id: "lettuce", recordType: "raw_material", stockOnHand: 0, unit: "kg" }]);
  assert.equal(result.available, 0);
  assert.match(result.reason, /Insufficient Lettuce/);
});

test("POS availability fails closed for missing recipes, invalid components and uncounted stock", () => {
  assert.equal(calculatePosProductAvailability({ stockMode: "made_to_order", recipe: [] }, []).available, 0);
  assert.equal(calculatePosProductAvailability({
    stockMode: "made_to_order", recipe: [{ ingredientId: "missing", quantity: 1 }]
  }, []).available, 0);
  const uncounted = calculatePosProductAvailability({
    stockMode: "made_to_order", recipe: [{ ingredientId: "x", quantity: 1 }]
  }, [{ id: "x", recordType: "raw_material", stockOnHand: null }]);
  assert.equal(uncounted.available, 0);
  assert.match(uncounted.reason, /Stock has not been counted/);
});

test("POS availability respects manual 86 flags and finished-product stock", () => {
  assert.equal(calculatePosProductAvailability({
    outOfStock: true, stockMode: "stocked", stockOnHand: 20
  }, []).available, 0);
  assert.equal(calculatePosProductAvailability({
    stockMode: "stocked", stockOnHand: 3.8
  }, []).available, 3);
  const uncountedFinished = calculatePosProductAvailability({
    stockMode: "stocked", stockOnHand: null
  }, []);
  assert.equal(uncountedFinished.available, 0);
  assert.match(uncountedFinished.reason, /has not been counted/);
});
