import test from "node:test";
import assert from "node:assert/strict";
import { buildGuestPurchaseHistory } from "../src/services/guestPurchaseHistory.js";

test("counts and totals completed sales linked to each guest only", () => {
  const result = buildGuestPurchaseHistory([
    { id: "1", guestId: "a", status: "completed", total: 50 },
    { id: "2", guestId: "a", status: "completed", total: 75.5 },
    { id: "3", guestId: "a", status: "cancelled", total: 100 },
    { id: "4", guestId: "b", status: "pending", total: 200 },
    { id: "5", status: "completed", total: 30 }
  ]);

  assert.equal(result.a.orderCount, 2);
  assert.equal(result.a.totalSpend, 125.5);
  assert.equal(result.b, undefined);
});

test("keeps the three most recent completed purchases", () => {
  const result = buildGuestPurchaseHistory([
    { id: "old", guestId: "a", status: "completed", total: 10, completedAt: new Date("2026-01-01") },
    { id: "new", guestId: "a", status: "completed", total: 20, completedAt: new Date("2026-03-01") },
    { id: "middle", guestId: "a", status: "completed", total: 15, completedAt: new Date("2026-02-01") },
    { id: "newest", guestId: "a", status: "completed", total: 25, completedAt: new Date("2026-04-01") }
  ]);

  assert.deepEqual(
    result.a.latestOrders.map(order => order.id),
    ["newest", "new", "middle"]
  );
  assert.equal(result.a.orderCount, 4);
  assert.equal(result.a.totalSpend, 70);
});

test("handles empty or invalid sales safely", () => {
  assert.deepEqual(buildGuestPurchaseHistory(), {});
  assert.deepEqual(buildGuestPurchaseHistory([
    { guestId: "a", status: "completed", total: "invalid" },
    { guestId: "a", status: "pending", total: 50 }
  ]), {});
});
