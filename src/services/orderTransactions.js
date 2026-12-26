import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";
import { ORDER_STATUSES, ORDER_TRANSITIONS } from "../config/transactionLifecycle.js";
import { assertStoreId } from "../config/store.js";
import { resolveEntityId } from "../config/recordIdentity.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireText } from "./recordValidation.js";
import { DEFAULT_LOYALTY_CONFIG } from "./loyaltyRewards.js";
import { prepareLoyaltyReward, applyLoyaltyReward } from "./loyaltyTransaction.js";

export async function updateOrderStatusTransaction({
  db, store, orderId, status, actorUid = null, extraFields = {}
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
    const reservationRef = current.reservationId
      ? doc(db, "stores", store, "guests", "reservations", "records", current.reservationId)
      : null;
    const reservationSnap = reservationRef ? await tx.get(reservationRef) : null;
    if (reservationRef && (!reservationSnap?.exists() || reservationSnap.data().salesOrderId !== transactionId)) {
      throw new Error("The linked reservation no longer references this POS order.");
    }
    let loyaltyReward = null;
    if (status === "completed" && current.guestId) {
      const settingsRef = doc(db, "stores", store, "loyalty", "settings");
      const settingsSnap = await tx.get(settingsRef);
      loyaltyReward = await prepareLoyaltyReward(tx, {
        db,
        store,
        orderId: transactionId,
        guestId: current.guestId,
        total: Math.max(0,
          Number(current.subtotal ?? current.total ?? current.net_amount ?? current.netSales ?? 0) -
          Number(current.discountAmount || 0)
        ),
        config: settingsSnap.exists() ? settingsSnap.data() : DEFAULT_LOYALTY_CONFIG,
        context: {
          channel: String(current.serviceType || current.channel || "dine-in")
            .toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, ""),
          items: (current.items || []).map(item => ({
            id: item.id,
            category: item.category,
            quantity: item.quantity,
            price: Number(item.price || 0),
            netLineTotal: Number(item.price || 0) * Number(item.quantity || 0) * (
              Number(current.subtotal || 0) > 0
                ? Math.max(0, Number(current.subtotal || 0) - Number(current.discountAmount || 0)) / Number(current.subtotal || 0)
                : 1
            )
          }))
        }
      });
    }

    if (!ORDER_STATUSES.includes(status))
      throw new Error("Invalid order status.");

    if (currentStatus === "completed") {
      if (status !== "completed") throw new Error("Completed orders cannot be changed.");
      if (kitchenSnap.data().status !== "completed") {
        const now = serverTimestamp();
        tx.update(kitchenRef, {
          status: "completed",
          completedAt: now,
          completedBy: actorUid,
          updatedAt: now,
          updatedBy: actorUid,
          actorUid,
          ...buildRecordMetadata({ actorUid, timestamp: now, existing: kitchenSnap.data() })
        });
      }
      return "already-completed";
    }
    if (["cancelled", "rejected"].includes(currentStatus)) {
      if (status === currentStatus) return "already-terminal";
      throw new Error(`${currentStatus[0].toUpperCase()}${currentStatus.slice(1)} orders cannot be changed.`);
    }
    if (currentStatus !== kitchenStatus)
      throw new Error("Sales and kitchen statuses are out of sync.");
    if (currentStatus === status) return "already-status";

    if (!ORDER_TRANSITIONS[currentStatus]?.includes(status))
      throw new Error(`Cannot change an order from ${currentStatus} to ${status}.`);

    const allowedExtras = status === "rejected" ? ["rejectionReason"] :
      status === "cancelled" ? ["cancellationReason"] : [];
    if (Object.keys(extraFields || {}).some(key => !allowedExtras.includes(key)))
      throw new Error("The order status update contains unsupported fields.");

    const now = serverTimestamp();
    const updates = { status, updatedAt: now, updatedBy: actorUid, actorUid };
    if (status === "preparing") {
      updates.acceptedAt = now;
      updates.acceptedBy = actorUid;
      updates.preparingAt = now;
    }
    if (status === "ready") updates.readyAt = now;
    if (status === "completed") {
      updates.completedAt = now;
      updates.completedBy = actorUid;
      updates.collectedAt = now;
    }
    if (status === "rejected") {
      updates.rejectedAt = now;
      updates.rejectedBy = actorUid;
      updates.rejectionReason = String(extraFields.rejectionReason || "").trim();
    }
    if (status === "cancelled") {
      updates.cancelledAt = now;
      updates.cancelledBy = actorUid;
      updates.cancellationReason = String(extraFields.cancellationReason || "").trim();
    }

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
      const ingredientUnits = new Map();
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
            const unit = String(line.unit || "").trim();
            const previousUnit = ingredientUnits.get(ingredientId);
            if (!unit || (previousUnit && previousUnit.toLowerCase() !== unit.toLowerCase())) {
              throw new Error(`The recipe for ${menu.name || id} has an inconsistent unit for ingredient ${ingredientId}.`);
            }
            ingredientUnits.set(ingredientId, unit);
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
        const savedUnit = ingredientUnits.get(id);
        const currentUnit = String(material.unit || "").trim();
        if (!currentUnit || currentUnit.toLowerCase() !== savedUnit.toLowerCase())
          throw new Error(`Inventory unit for ${material.name || id} changed after this order was created. Review the recipe before completing it.`);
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
        const movementRef = doc(
          db, "stores", store, "inventory", item.id, "movements", "sale_" + orderId
        );
        tx.update(item.ref, {
          stockOnHand: item.after,
          lastSaleOrderId: orderId,
          lastSaleMovementId: "sale_" + orderId,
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
          productId: item.id,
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
    if (reservationRef) tx.update(reservationRef, {
      orderStatus: status,
      orderUpdatedAt: now,
      updatedAt: now,
      updatedBy: actorUid,
      ...(status === "completed" ? { orderCompletedAt: now } : {}),
      ...(status === "cancelled" ? { orderCancelledAt: now } : {})
    });
    if (loyaltyReward) {
      applyLoyaltyReward(tx, loyaltyReward, {
        orderNumber: current.orderNumber || transactionId,
        actorUid,
        now
      });
    }
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    tx.set(auditRef, buildAuditRecord({
      action: "order_status_changed", entityType: "sales_order", entityId: transactionId,
      actorUid, sourceModule: "sales-kitchen", oldValue: currentStatus, newValue: status,
      details: {
        orderNumber: current.orderNumber || transactionId,
        loyaltyPointsAwarded: loyaltyReward?.points || 0,
        guestId: current.guestId || null
      }, createdAt: now
    }));
    return status;
  });
}


export async function updateKitchenItemStateTransaction({
  db, store, orderId, index, status, actorUid = null, station = ""
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid, "A signed-in kitchen employee");
  requireText(orderId, "Order ID");
  if (!Number.isInteger(index) || index < 0) throw new Error("A valid kitchen item index is required.");
  if (!["cooking", "done"].includes(status)) throw new Error("Invalid kitchen item status.");

  const salesRef = doc(db, "stores", store, "sales", orderId);
  const kitchenRef = doc(db, "stores", store, "kitchen", orderId);
  return runTransaction(db, async tx => {
    const [salesSnap, kitchenSnap] = await Promise.all([
      tx.get(salesRef), tx.get(kitchenRef)
    ]);
    if (!salesSnap.exists() || !kitchenSnap.exists())
      throw new Error("The linked Sales order or Kitchen ticket is missing.");
    const sales = salesSnap.data(), kitchen = kitchenSnap.data();
    const currentStatus = sales.status || "new";
    if (currentStatus !== (kitchen.status || "new"))
      throw new Error("Sales and kitchen statuses are out of sync.");
    if (["completed", "cancelled", "rejected"].includes(currentStatus))
      throw new Error("This order is no longer active.");
    const items = kitchen.items || kitchen.ticketItems || [];
    if (!items[index]) throw new Error("Ticket item no longer exists.");

    const now = serverTimestamp();
    const states = { ...(kitchen.kdsItemStates || {}) };
    const key = String(index);
    const previous = states[key] || {};
    const previousStatus = previous.status || items[index].kdsStatus || items[index].status || "queued";
    if (previousStatus === status) return { status: currentStatus, allDone: false, unchanged: true };
    if (status === "cooking" && previousStatus === "done")
      throw new Error("A completed kitchen item must be recalled before preparation restarts.");

    states[key] = {
      ...previous,
      status,
      station: String(station || items[index].station || items[index].kdsStation || "Assembly / Expo"),
      ...(status === "cooking" ? { stationStartedAt: now } : {
        stationBumpedAt: now, stationBumpedBy: actorUid
      }),
      updatedAt: now,
      updatedBy: actorUid,
      actorUid
    };
    const allDone = items.every((item, itemIndex) =>
      (states[String(itemIndex)]?.status || item.kdsStatus || item.status || "queued") === "done"
    );

    const orderUpdates = { actorUid };
    if (currentStatus === "new" && status === "cooking") {
      orderUpdates.status = "preparing";
      orderUpdates.acceptedAt = now;
      orderUpdates.acceptedBy = actorUid;
      orderUpdates.preparingAt = now;
    } else if (currentStatus === "ready" && status === "cooking") {
      orderUpdates.status = "preparing";
      orderUpdates.acceptedAt = now;
      orderUpdates.acceptedBy = actorUid;
      orderUpdates.preparingAt = now;
    } else if (currentStatus === "preparing" && allDone) {
      orderUpdates.status = "ready";
      orderUpdates.readyAt = now;
    }

    tx.update(kitchenRef, {
      kdsItemStates: states,
      ...orderUpdates,
      actorUid,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: kitchen })
    });
    if (orderUpdates.status) {
      tx.update(salesRef, {
        ...orderUpdates,
        ...buildRecordMetadata({ actorUid, timestamp: now, existing: sales })
      });
    }
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    tx.set(auditRef, buildAuditRecord({
      action: "kds_item_status_changed",
      entityType: "kitchen_ticket",
      entityId: orderId,
      actorUid,
      sourceModule: "kitchen-display",
      oldValue: previousStatus,
      newValue: status,
      details: { orderId, itemIndex: index, station: states[key].station, orderStatus: orderUpdates.status || currentStatus },
      createdAt: now
    }));
    return { status: orderUpdates.status || currentStatus, allDone };
  });
}

export async function recallKitchenItemsTransaction({
  db, store, orderId, indexes = [], actorUid = null
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid, "A signed-in kitchen employee");
  const salesRef = doc(db, "stores", store, "sales", orderId);
  const kitchenRef = doc(db, "stores", store, "kitchen", orderId);
  return runTransaction(db, async tx => {
    const [salesSnap, kitchenSnap] = await Promise.all([tx.get(salesRef), tx.get(kitchenRef)]);
    if (!salesSnap.exists() || !kitchenSnap.exists()) throw new Error("Ticket cannot be recalled.");
    const sales = salesSnap.data(), kitchen = kitchenSnap.data();
    const currentStatus = sales.status || "new";
    if (currentStatus !== (kitchen.status || "new")) throw new Error("Sales and kitchen statuses are out of sync.");
    if (["completed", "cancelled", "rejected"].includes(currentStatus))
      throw new Error("This order cannot be recalled.");
    const items = kitchen.items || kitchen.ticketItems || [];
    const states = { ...(kitchen.kdsItemStates || {}) };
    const targetIndexes = indexes.length ? indexes : items.map((_, index) => index);
    const now = serverTimestamp();
    for (const index of targetIndexes) {
      if (!Number.isInteger(index) || !items[index]) throw new Error("A recalled item no longer exists.");
      const previous = states[String(index)] || {};
      states[String(index)] = {
        ...previous, status: "queued", stationBumpedAt: null,
        updatedAt: now, updatedBy: actorUid, actorUid
      };
    }
    const updates = { recalledAt: now, updatedAt: now, updatedBy: actorUid, actorUid };
    if (currentStatus === "ready") updates.status = "preparing";
    tx.update(kitchenRef, {
      ...updates, kdsItemStates: states,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: kitchen })
    });
    if (updates.status) {
      tx.update(salesRef, {
        ...updates,
        ...buildRecordMetadata({ actorUid, timestamp: now, existing: sales })
      });
    }
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    tx.set(auditRef, buildAuditRecord({
      action: "kds_ticket_recalled",
      entityType: "kitchen_ticket",
      entityId: orderId,
      actorUid,
      sourceModule: "kitchen-display",
      details: { orderId, indexes: targetIndexes, fromStatus: currentStatus, toStatus: updates.status || currentStatus },
      createdAt: now
    }));
    return updates.status || currentStatus;
  });
}
