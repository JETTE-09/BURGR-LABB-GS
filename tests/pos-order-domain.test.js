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
