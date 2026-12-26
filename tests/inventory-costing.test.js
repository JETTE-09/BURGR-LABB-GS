import test from "node:test";
import assert from "node:assert/strict";
import { calculateInventoryValuation, resolveInventoryUnitCost } from "../src/services/inventoryCosting.js";

test("unit cost resolves saved costing fields in canonical fallback order", () => {
  assert.equal(resolveInventoryUnitCost({ costPrice: null, weightedAverageCost: "4.25", averageCost: 5 }), 4.25);
  assert.equal(resolveInventoryUnitCost({ costPrice: "invalid", weightedAverageCost: -1, averageCost: "3.5" }), 3.5);
  assert.equal(resolveInventoryUnitCost({ costPerUnit: 0 }), 0);
  assert.equal(resolveInventoryUnitCost({}), null);
  assert.equal(resolveInventoryUnitCost({}, 2.75), 2.75);
  assert.equal(resolveInventoryUnitCost({}, -1), null);
});

test("inventory valuation excludes unknown costs and invalid stock balances without inventing value", () => {
  const result = calculateInventoryValuation([
    { stockOnHand: 10, costPrice: 2 },
    { stockOnHand: 4, weightedAverageCost: 3.5 },
    { stockOnHand: 7 },
    { stockOnHand: -2, costPrice: 9 },
    { stockOnHand: "unknown", costPrice: 9 }
  ]);
  assert.deepEqual(result, { totalValue: 34, valuedItemCount: 2, unvaluedItemCount: 1, invalidBalanceCount: 2 });
});
