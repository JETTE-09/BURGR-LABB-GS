import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";
import { ORDER_STATUSES, ORDER_TRANSITIONS } from "../config/transactionLifecycle.js";
import { assertStoreId } from "../config/store.js";
import { resolveEntityId } from "../config/recordIdentity.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireText } from "./recordValidation.js";

export async function updateOrderStatusTransaction({
  db, store, orderId, status, actorUid = null
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid, "A signed-in employee");
  requireText(status, "Order status");
  const transactionId = resolveEntityId("transaction", { orderId });
  if (!transactionId) throw new Error("A valid order transaction ID is required.");
  const salesRef = doc(db, "stores", store, "sales", transactionId);
  const kitchenRef = doc(db, "stores", store, "kitchen", transactionId);

  return runTransaction(db, async tx => {
    const [salesSnap, kitchenSnap] = await Promise.all([
      tx.get(salesRef), tx.get(kitchenRef)
    ]);
    if (!salesSnap.exists()) throw new Error("Sales order no longer exists.");
    if (!kitchenSnap.exists()) throw new Error("Kitchen ticket is missing.");

    const current = salesSnap.data();
    const currentStatus = current.status || "new";
    const kitchenStatus = kitchenSnap.data().status || "new";

    if (!ORDER_STATUSES.includes(status))
      throw new Error("Invalid order status.");

    if (currentStatus === "completed") {
      if (kitchenSnap.data().status !== "completed") {
        const now = serverTimestamp();
        tx.update(kitchenRef, {
          status: "completed",
          completedAt: current.completedAt || now,
          ...buildRecordMetadata({ actorUid, timestamp: now, existing: kitchenSnap.data() })
        });
      }
      return "already-completed";
    }
    if (currentStatus === "cancelled")
      throw new Error("Cancelled orders cannot be changed.");
    if (currentStatus !== kitchenStatus)
      throw new Error("Sales and kitchen statuses are out of sync.");

    if (!ORDER_TRANSITIONS[currentStatus]?.includes(status))
      throw new Error(`Cannot change an order from ${currentStatus} to ${status}.`);

    const now = serverTimestamp();
    const updates = { status, updatedAt: now, updatedBy: actorUid, actorUid };
    if (status === "completed") updates.completedBy = actorUid;

    if (status === "completed") {
      const products = new Map();
      for (const item of current.items || []) {
        const id = resolveEntityId("product", item);
        const quantity = Number(item.quantity);
        if (!id || !Number.isInteger(quantity) || quantity <= 0)
          throw new Error("Order contains an invalid product or quantity.");

        const mode = item.stockMode === "stocked" ? "stocked" :
          item.stockMode === "made_to_order" ? "made_to_order" : null;
        const recipe = Array.isArray(item.recipe) ? item.recipe : null;
        const previous = products.get(id);
        if (previous) {
          if (previous.mode !== mode ||
              JSON.stringify(previous.recipe) !== JSON.stringify(recipe))
            throw new Error("Order contains inconsistent product snapshots.");
          previous.quantity += quantity;
        } else {
          products.set(id, {
            quantity, mode, recipe, name: item.name || id
          });
        }
      }
      if (!products.size) throw new Error("This order has no valid items.");

      const entries = [...products.entries()];
      const menuRefs = entries.map(([id]) =>
        doc(db, "stores", store, "inventory", id)
      );
      const menuSnaps = await Promise.all(menuRefs.map(ref => tx.get(ref)));
      const ingredientNeeds = new Map();
      const stockedNeeds = [];

      menuSnaps.forEach((snap, index) => {
        const [id, saved] = entries[index];
        if (!snap.exists()) throw new Error(`Menu product no longer exists (${id}).`);
        const menu = snap.data();
        const mode = saved.mode || (
          menu.stockMode === "stocked" ? "stocked" : "made_to_order"
        );
        const recipe = saved.recipe || menu.recipe || [];

        if (mode === "stocked") {
          stockedNeeds.push({
            id, quantity: saved.quantity, name: saved.name || menu.name || id
          });
        } else {
          if (!Array.isArray(recipe) || !recipe.length)
            throw new Error(`${menu.name || id} has no recipe.`);
          for (const line of recipe) {
            const ingredientId = line.ingredientId;
            const amount = Number(line.quantity);
            if (!ingredientId || !Number.isFinite(amount) || amount <= 0)
              throw new Error(`The recipe for ${menu.name || id} is invalid.`);
            ingredientNeeds.set(
              ingredientId,
              (ingredientNeeds.get(ingredientId) || 0) + amount * saved.quantity
            );
          }
        }
      });

      const ingredientEntries = [...ingredientNeeds.entries()];
      const ingredientRefs = ingredientEntries.map(([id]) =>
        doc(db, "stores", store, "inventory", id)
      );
      const ingredientSnaps = ingredientRefs.length
        ? await Promise.all(ingredientRefs.map(ref => tx.get(ref))) : [];

      const deductions = [];
      ingredientSnaps.forEach((snap, index) => {
        const [id, amount] = ingredientEntries[index];
        if (!snap.exists()) throw new Error(`Recipe ingredient no longer exists (${id}).`);
        const material = snap.data();
        if (material.recordType !== "raw_material")
          throw new Error(`${material.name || id} is not a raw material.`);
        const stock = material.stockOnHand;
        if (typeof stock !== "number" || !Number.isFinite(stock))
          throw new Error(`Stock has not been counted for ${material.name || id}.`);
        if (stock < amount)
          throw new Error(`Insufficient ${material.name || id}. Available: ${stock}; required: ${amount}.`);
        deductions.push({
          ref: ingredientRefs[index], id, name: material.name || id, existing: material,
          before: stock, amount, after: stock - amount,
          unit: material.unit || "", type: "recipe_sale"
        });
      });

      stockedNeeds.forEach(item => {
        const index = entries.findIndex(([id]) => id === item.id);
        const snap = menuSnaps[index];
        const stock = snap.data().stockOnHand;
        if (typeof stock !== "number" || !Number.isFinite(stock))
          throw new Error(`Stock has not been counted for ${item.name}.`);
        if (stock < item.quantity)
          throw new Error(`Insufficient stock for ${item.name}. Available: ${stock}; required: ${item.quantity}.`);
        deductions.push({
          ref: menuRefs[index], id: item.id, name: item.name, existing: snap.data(),
          before: stock, amount: item.quantity, after: stock - item.quantity,
          unit: "", type: "sale"
        });
      });

      for (const item of deductions) {
        const movementRef = doc(collection(
          db, "stores", store, "inventory", item.id, "movements"
        ));
        tx.update(item.ref, {
          stockOnHand: item.after,
          ...buildRecordMetadata({ actorUid, timestamp: now, existing: item.existing })
        });
        tx.set(movementRef, {
          type: item.type,
          quantityBefore: item.before,
          quantityChange: -item.amount,
          quantityAfter: item.after,
          unit: item.unit,
          reason: `Completed order ${current.orderNumber || orderId}`,
          salesOrderId: orderId,
          actorUid,
          ...buildRecordMetadata({ actorUid, timestamp: now })
        });
      }
      updates.completedAt = now;
    }

    tx.update(salesRef, {
      ...updates,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: current })
    });
    tx.update(kitchenRef, {
      ...updates,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: kitchenSnap.data() })
    });
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    tx.set(auditRef, buildAuditRecord({
      action: "order_status_changed", entityType: "sales_order", entityId: transactionId,
      actorUid, sourceModule: "sales-kitchen", oldValue: currentStatus, newValue: status,
      details: { orderNumber: current.orderNumber || transactionId }, createdAt: now
    }));
    return status;
  });
}
