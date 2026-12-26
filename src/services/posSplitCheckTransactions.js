import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireText } from "./recordValidation.js";
import { buildPosSplitCheckPlan } from "./posOrderDomain.js";

const SAFE_CHECK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const roundMoney = value => Number(Number(value).toFixed(2));

/**
 * Persist an immutable split-check plan against the order's snapshotted lines.
 * A plan can only be created once, before any payment has been captured.
 * Payment settlement is deliberately handled by a separate transaction flow.
 */
export async function createPosSplitCheckPlan({
  db, store, actorUid, orderId, allocations
}) {
  assertStoreId(store);
  const actor = requireActorUid(actorUid, "A signed-in POS operator");
  const order = requireText(orderId, "Sales order ID");
  const saleRef = doc(db, "stores", store, "sales", order);
  const planRef = doc(db, "stores", store, "sales", order, "splitCheckPlans", "current");
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));

  return runTransaction(db, async transaction => {
    const [saleSnapshot, existingPlan] = await Promise.all([
      transaction.get(saleRef),
      transaction.get(planRef)
    ]);
    if (!saleSnapshot.exists()) throw new Error("The sales order no longer exists.");
    if (existingPlan.exists()) throw new Error("This order already has a split-check plan.");
    const sale = saleSnapshot.data();
    if (sale.sourceModule !== "pos" || sale.storeId !== store) {
      throw new Error("Only a valid POS order can be split into checks.");
    }
    if (sale.paymentStatus !== "unpaid" || Number(sale.paidAmount || 0) !== 0 || sale.lastPaymentId) {
      throw new Error("Split checks must be created before any payment is captured.");
    }
    if (!Array.isArray(sale.items) || sale.items.length === 0) {
      throw new Error("The order has no snapshotted items to allocate.");
    }

    const plan = buildPosSplitCheckPlan(sale.items, allocations, Number(sale.discountAmount || 0));
    if (plan.checks.length < 2) throw new Error("A split-check plan must contain at least two checks.");
    if (Math.abs(plan.total - Number(sale.total)) > 0.01) {
      throw new Error("The split-check total does not reconcile to the original sales order.");
    }
    for (const check of plan.checks) {
      if (!SAFE_CHECK_ID.test(check.checkId)) {
        throw new Error("Split-check IDs may contain only letters, numbers, underscores and hyphens.");
      }
    }

    const now = serverTimestamp();
    const metadata = buildRecordMetadata({ actorUid: actor, timestamp: now });
    transaction.set(planRef, {
      planId: "current",
      orderId: order,
      orderNumber: sale.orderNumber || order,
      status: "active",
      checkIds: plan.checks.map(check => check.checkId),
      subtotal: plan.subtotal,
      discountAmount: plan.discountAmount,
      total: plan.total,
      currency: "PHP",
      actorUid: actor,
      sourceModule: "pos",
      ...metadata
    });

    for (const check of plan.checks) {
      const checkRef = doc(db, "stores", store, "sales", order, "splitChecks", check.checkId);
      transaction.set(checkRef, {
        checkId: check.checkId,
        orderId: order,
        orderNumber: sale.orderNumber || order,
        allocations: check.allocations,
        subtotal: check.subtotal,
        discountAmount: check.discountAmount,
        total: check.total,
        paidAmount: 0,
        balanceDue: check.total,
        paymentStatus: "unpaid",
        currency: "PHP",
        actorUid: actor,
        sourceModule: "pos",
        ...metadata
      });
    }

    transaction.set(auditRef, buildAuditRecord({
      action: "pos_split_checks_created",
      entityType: "sales_order",
      entityId: order,
      actorUid: actor,
      sourceModule: "pos",
      createdAt: now,
      details: {
        orderNumber: sale.orderNumber || order,
        checkCount: plan.checks.length,
        checkIds: plan.checks.map(check => check.checkId),
        subtotal: plan.subtotal,
        discountAmount: plan.discountAmount,
        total: roundMoney(plan.total)
      }
    }));

    return {
      orderId: order,
      planId: "current",
      checkCount: plan.checks.length,
      checks: plan.checks,
      total: plan.total
    };
  });
}
