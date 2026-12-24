import test from "node:test";
import assert from "node:assert/strict";
import { calculateDailyBusinessSummary } from "../src/services/dashboardMetrics.js";

const now = new Date(2026, 11, 24, 12, 0, 0);

test("daily sales include completed orders, discounts and actual order totals only", () => {
  const result = calculateDailyBusinessSummary({
    sales: [
      { status: "completed", subtotal: 200, discountAmount: 20, total: 180, completedAt: new Date(2026, 11, 24, 9) },
      { status: "completed", total: 100, createdAt: new Date(2026, 11, 23, 9) },
      { status: "cancelled", subtotal: 500, total: 500, createdAt: new Date(2026, 11, 24, 10) }
    ]
  }, now);

  assert.deepEqual(result.todaySales, { count: 1, gross: 200, discounts: 20, total: 180 });
  assert.equal(result.yesterdaySales.total, 100);
});

test("expenses and supplier payments are counted separately by their recorded dates", () => {
  const result = calculateDailyBusinessSummary({
    finance: [
      { amount: 50, incurredAt: new Date(2026, 11, 24, 8) },
      { amount: 90, incurredAt: new Date(2026, 11, 23, 8) }
    ],
    payments: [
      { amount: 300, paymentDate: "2026-12-24" },
      { amount: 100, paymentDate: "2026-12-23" }
    ]
  }, now);

  assert.equal(result.expenses, 50);
  assert.equal(result.expenseCount, 1);
  assert.equal(result.supplierPayments, 300);
  assert.equal(result.supplierPaymentCount, 1);
});

test("inventory alerts and active kitchen tickets are summarized", () => {
  const result = calculateDailyBusinessSummary({
    inventory: [
      { id: "low", recordType: "raw_material", stockOnHand: 2, reorderLevel: 3 },
      { id: "out", recordType: "raw_material", stockOnHand: 0, reorderLevel: 3 },
      { id: "healthy", recordType: "raw_material", stockOnHand: 10, reorderLevel: 3 }
    ],
    kitchen: [
      { status: "new" },
      { status: "preparing" },
      { status: "completed" },
      { status: "cancelled" }
    ]
  }, now);

  assert.equal(result.lowStockCount, 1);
  assert.equal(result.outOfStockCount, 1);
  assert.equal(result.activeKitchenCount, 2);
});
