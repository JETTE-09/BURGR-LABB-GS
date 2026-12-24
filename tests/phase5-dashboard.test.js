import test from "node:test";
import assert from "node:assert/strict";
import { calculateDashboardMetrics } from "../src/services/dashboardMetrics.js";

const now = new Date("2026-12-24T12:00:00");
const recent = days => new Date(now.getTime() - days * 86400000);

test("revenue includes completed orders only and respects reporting period", () => {
  const result = calculateDashboardMetrics({
    sales: [
      { id: "a", status: "completed", total: 100, completedAt: recent(1) },
      { id: "b", status: "pending", total: 500, createdAt: recent(1) },
      { id: "c", status: "completed", total: 200, completedAt: recent(40) }
    ]
  }, "7", now);

  assert.equal(result.completed.length, 1);
  assert.equal(result.revenue, 100);
});

test("expenses are separate from purchase orders and supplier payments", () => {
  const result = calculateDashboardMetrics({
    finance: [
      { amount: 250, incurredAt: recent(1) },
      { amount: 75, incurredAt: recent(10) }
    ],
    purchasing: [{ total: 5000, status: "ordered" }],
    bills: [{ amount: 1000, paidAmount: 400 }]
  }, "7", now);

  assert.equal(result.expenseTotal, 250);
  assert.equal(result.expenses.length, 1);
  assert.equal(result.openOrders.length, 1);
  assert.equal(result.outstanding, 600);
});

test("supplier balances use saved balance when available", () => {
  const result = calculateDashboardMetrics({
    bills: [
      { amount: 1000, paidAmount: 300, balance: 650 },
      { amount: 500, paidAmount: 500 },
      { amount: 100, paidAmount: 150 }
    ]
  }, "all", now);

  assert.equal(result.outstanding, 650);
});

test("drawer summary counts only open sessions", () => {
  const result = calculateDashboardMetrics({
    sessions: [
      { status: "open", drawerName: "Front" },
      { status: "closed", drawerName: "Front" },
      { status: "open", drawerName: "Back" }
    ]
  }, "all", now);

  assert.equal(result.openSessions.length, 2);
});

test("inventory alerts and menu availability respect ingredient recipes", () => {
  const result = calculateDashboardMetrics({
    inventory: [
      { id: "bun", recordType: "raw_material", stockOnHand: 2, reorderLevel: 3 },
      { id: "patty", recordType: "raw_material", stockOnHand: 10, reorderLevel: 2 },
      { id: "burger", isMenuItem: true, active: true, recipe: [
        { ingredientId: "bun", quantity: 1 },
        { ingredientId: "patty", quantity: 1 }
      ] },
      { id: "soldout", isMenuItem: true, active: true, stockOnHand: 0 }
    ]
  }, "all", now);

  assert.equal(result.stockAlerts.length, 1);
  assert.equal(result.availableMenu.length, 1);
  assert.equal(result.availableMenu[0].id, "burger");
});

test("workforce summaries respect date period and ignore invalid dates", () => {
  const result = calculateDashboardMetrics({
    workforce: [
      { date: "2026-12-23" },
      { date: "2026-11-01" },
      { date: "not-a-date" }
    ],
    attendance: [
      { createdAt: recent(1) },
      { createdAt: recent(40) }
    ]
  }, "7", now);

  assert.equal(result.shifts.length, 1);
  assert.equal(result.attendance.length, 1);
});

test("kitchen excludes completed, cancelled and void tickets", () => {
  const result = calculateDashboardMetrics({
    kitchen: [
      { status: "pending" },
      { status: "preparing" },
      { status: "completed" },
      { status: "cancelled" },
      { status: "void" }
    ]
  }, "all", now);

  assert.equal(result.activeKitchen.length, 2);
});
