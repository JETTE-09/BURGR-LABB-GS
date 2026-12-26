import test from "node:test";
import assert from "node:assert/strict";
import { normalizePosLineSelections, validatePosCheckAllocations } from "../src/services/posOrderDomain.js";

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

import { buildPosSplitCheckPlan } from "../src/services/posOrderDomain.js";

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
