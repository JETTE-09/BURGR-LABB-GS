
import test from "node:test";
import assert from "node:assert/strict";
import { getInventoryAlerts } from "../src/services/inventoryAlerts.js";

test("detects low and out-of-stock items using supported threshold fields", () => {
  const result = getInventoryAlerts([
    { id: "a", stockOnHand: 2, reorderLevel: 5 },
    { id: "b", stockOnHand: 3, minimumStock: 4 },
    { id: "c", stockOnHand: 0 },
    { id: "d", stockOnHand: 10, lowStockAt: 2 },
    { id: "e", stockOnHand: null, reorderLevel: 5 }
  ]);
  assert.deepEqual(result.map(x => x.id), ["a", "b", "c"]);
  assert.equal(result[0].suggestedQuantity, 3);
  assert.equal(result[2].alertStatus, "out_of_stock");
  assert.equal(result[2].suggestedQuantity, null);
});

test("does not flag healthy stock or invent a suggested quantity", () => {
  const result = getInventoryAlerts([
    { id: "a", stockOnHand: 8, reorderLevel: 5 },
    { id: "b", stockOnHand: 2 }
  ]);
  assert.deepEqual(result, []);
});

test("supports a zero reorder threshold for zero stock", () => {
  const result = getInventoryAlerts([
    { id: "a", stockOnHand: 0, reorderLevel: 0 }
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].suggestedQuantity, 0);
});
