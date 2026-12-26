import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { buildAuditRecord } from "./auditRecords.js";

function requireOperation({ db, store, itemId, actorUid, reason }) {
  if (!db || !store || !itemId || !actorUid || !String(reason || "").trim()) {
    throw new Error("Inventory operation requires a database, store, SKU, signed-in manager and reason.");
  }
}

export async function postInventoryAdjustmentTransaction({
  db, store, itemId, quantity, reason, actorUid
}) {
  requireOperation({ db, store, itemId, actorUid, reason });
  const amount = Number(quantity);
  if (!Number.isFinite(amount) || amount === 0) {
    throw new Error("Enter a non-zero adjustment quantity.");
  }
  const cleanReason = String(reason).trim();

  return runTransaction(db, async tx => {
    const itemRef = doc(db, "stores", store, "inventory", itemId);
    const movementRef = doc(collection(db, "stores", store, "inventory", itemId, "movements"));
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    const snap = await tx.get(itemRef);
    if (!snap.exists()) throw new Error("SKU no longer exists.");
    const data = snap.data();
    const before = Number(data.stockOnHand);
    const after = before + amount;
    if (!Number.isFinite(before) || before < 0) {
      throw new Error("SKU has no verified non-negative stock balance.");
    }
    if (after < 0) throw new Error("Adjustment would create a negative stock balance.");

    tx.update(itemRef, {
      stockOnHand: after,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
    tx.set(movementRef, {
      type: "adjustment",
      quantityBefore: before,
      quantityChange: amount,
      quantityAfter: after,
      baseUnit: data.baseUnit || data.unit || "unit",
      reason: cleanReason,
      actorUid,
      createdAt: serverTimestamp()
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "inventory",
      entityId: itemId,
      action: "stock_adjustment_posted",
      actorUid,
      oldValue: { stockOnHand: before },
      newValue: { stockOnHand: after, quantityChange: amount, reason: cleanReason, movementId: movementRef.id },
      details: { movementId: movementRef.id, reason: cleanReason },
      sourceModule: "inventory",
      createdAt: serverTimestamp()
    }));
    return { itemId, before, after, quantityChange: amount, movementId: movementRef.id };
  });
}

export async function transferInventoryTransaction({
  db, store, itemId, quantity, from, to, reason, actorUid
}) {
  requireOperation({ db, store, itemId, actorUid, reason });
  const enteredQuantity = Number(quantity);
  if (!Number.isFinite(enteredQuantity) || enteredQuantity <= 0 || !from || !to || from === to) {
    throw new Error("Choose a positive quantity and two different stock zones.");
  }
  const cleanReason = String(reason).trim();

  return runTransaction(db, async tx => {
    const itemRef = doc(db, "stores", store, "inventory", itemId);
    const outgoingRef = doc(collection(db, "stores", store, "inventory", itemId, "movements"));
    const incomingRef = doc(collection(db, "stores", store, "inventory", itemId, "movements"));
    const transferRef = doc(collection(db, "stores", store, "stockTransfers"));
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    const snap = await tx.get(itemRef);
    if (!snap.exists()) throw new Error("SKU no longer exists.");
    const data = snap.data();
    const factor = Number(data.countToBase ?? 1);
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new Error("SKU has an invalid count-unit conversion factor.");
    }
    const amount = enteredQuantity * factor;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("Transfer quantity produces an invalid base-unit amount.");
    }

    const balances = { ...(data.zoneBalances || {}) };
    const sourceBefore = Number(balances[from] ?? (data.zone === from ? data.stockOnHand : 0));
    const destinationBefore = Number(balances[to] ?? 0);
    if (!Number.isFinite(sourceBefore) || sourceBefore < 0
      || !Number.isFinite(destinationBefore) || destinationBefore < 0) {
      throw new Error("A zone has no verified non-negative stock balance.");
    }
    if (sourceBefore < amount) throw new Error("Insufficient stock in the source zone.");

    const sourceAfter = sourceBefore - amount;
    const destinationAfter = destinationBefore + amount;
    balances[from] = sourceAfter;
    balances[to] = destinationAfter;
    const baseUnit = data.baseUnit || data.unit || "unit";

    tx.update(itemRef, {
      zoneBalances: balances,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
    tx.set(outgoingRef, {
      type: "transfer_out",
      quantityBefore: sourceBefore,
      quantityChange: -amount,
      quantityAfter: sourceAfter,
      zone: from,
      transferId: transferRef.id,
      reason: cleanReason,
      actorUid,
      createdAt: serverTimestamp()
    });
    tx.set(incomingRef, {
      type: "transfer_in",
      quantityBefore: destinationBefore,
      quantityChange: amount,
      quantityAfter: destinationAfter,
      zone: to,
      transferId: transferRef.id,
      reason: cleanReason,
      actorUid,
      createdAt: serverTimestamp()
    });
    tx.set(transferRef, {
      itemId,
      itemName: data.name || itemId,
      quantity: amount,
      enteredQuantity,
      enteredUnit: data.countUnit || data.unit || baseUnit,
      conversionFactor: factor,
      baseUnit,
      from,
      to,
      reason: cleanReason,
      actorUid,
      createdAt: serverTimestamp()
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "inventory_transfer",
      entityId: transferRef.id,
      action: "stock_transfer_posted",
      actorUid,
      oldValue: { from, sourceBalance: sourceBefore, destinationBalance: destinationBefore },
      newValue: { from, to, quantity: amount, itemId, sourceBalance: sourceAfter, destinationBalance: destinationAfter },
      details: { transferId: transferRef.id },
      sourceModule: "inventory",
      createdAt: serverTimestamp()
    }));
    return { transferId: transferRef.id, itemId, quantity: amount, from, to, sourceAfter, destinationAfter };
  });
}
