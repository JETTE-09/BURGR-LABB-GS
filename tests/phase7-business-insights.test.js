import test from "node:test";
import assert from "node:assert/strict";
import { calculateBusinessInsights } from "../src/services/dashboardMetrics.js";

const now = new Date(2026, 11, 24, 15, 0, 0);
const stamp = (day, hour = 12) => new Date(2026, 11, day, hour);

test("insights rank completed item sales and ignore unfinished orders", () => {
  const result = calculateBusinessInsights({
    sales: [
      { status: "completed", completedAt: stamp(24, 10), total: 150, items: [
        { id: "burger", name: "Burger", price: 50, quantity: 3 }
      ] },
      { status: "completed", completedAt: stamp(23, 11), total: 100, items: [
        { id: "fries", name: "Fries", price: 25, quantity: 4 }
      ] },
      { status: "pending", createdAt: stamp(24), total: 999, items: [
        { id: "burger", name: "Burger", price: 50, quantity: 20 }
      ] }
    ], inventory: [{ id: "burger", name: "Burger", isMenuItem: true, active: true },
      { id: "fries", name: "Fries", isMenuItem: true, active: true },
      { id: "shake", name: "Shake", isMenuItem: true, active: true }]
  }, "30", now);

  assert.equal(result.orderCount, 2);
  assert.equal(result.revenue, 250);
  assert.equal(result.products[0].id, "fries");
  assert.equal(result.products[0].quantity, 4);
  assert.equal(result.slowMoving.find(x => x.id === "shake").quantity, 0);
});

test("customer and peak-period metrics use linked completed orders", () => {
  const result = calculateBusinessInsights({ sales: [
    { status: "completed", completedAt: stamp(24, 10), total: 100, guestId: "g1", customerName: "A", items: [] },
    { status: "completed", completedAt: stamp(23, 10), total: 200, guestId: "g1", customerName: "A", items: [] },
    { status: "completed", completedAt: stamp(22, 18), total: 50, items: [] },
    { status: "cancelled", completedAt: stamp(24, 10), total: 500, guestId: "g2", items: [] }
  ] }, "30", now);

  assert.equal(result.customerCount, 1);
  assert.equal(result.repeatCustomers, 1);
  assert.equal(result.unlinkedOrders, 1);
  assert.equal(result.averageOrderValue, 350 / 3);
  assert.equal(result.peakHours[0].hour, 10);
});

test("daily, weekly and monthly trends return stable periods", () => {
  const result = calculateBusinessInsights({ sales: [
    { status: "completed", completedAt: stamp(24), total: 75, items: [] }
  ] }, "30", now);

  assert.equal(result.dailyTrend.length, 7);
  assert.equal(result.weeklyTrend.length, 8);
  assert.equal(result.monthlyTrend.length, 6);
  assert.equal(result.dailyTrend.at(-1).total, 75);
});
