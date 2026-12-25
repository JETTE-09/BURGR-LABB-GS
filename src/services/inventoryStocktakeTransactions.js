import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { buildAuditRecord } from "./auditRecords.js";

export async function approveStocktakeTransaction({ db, store, stocktakeId, actorUid }) {
  if (!db || !store || !stocktakeId || !actorUid) {
    throw new Error("Stocktake approval requires a database, store, stocktake and signed-in manager.");
  }

  return runTransaction(db, async tx => {
    const countRef = doc(db, "stores", store, "stocktakes", stocktakeId);
    const countSnap = await tx.get(countRef);
    if (!countSnap.exists() || countSnap.data().status !== "pending") {
      throw new Error("This count is no longer pending.");
    }

    const rows = countSnap.data().rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error("The stocktake has no count rows to approve.");
    }
    const ids = rows.map(row => row.itemId);
    if (ids.some(id => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) {
      throw new Error("The stocktake contains a missing or duplicate SKU.");
    }

    const inventoryRefs = rows.map(row => doc(db, "stores", store, "inventory", row.itemId));
    const inventorySnaps = await Promise.all(inventoryRefs.map(ref => tx.get(ref)));
    const validated = rows.map((row, index) => {
      const snap = inventorySnaps[index];
      if (!snap.exists()) throw new Error("A counted SKU no longer exists.");
      const current = snap.data();
      const before = Number(current.stockOnHand);
      const countedSystem = Number(row.systemQty);
      const factor = Number(row.countToBase);
      const physicalCount = Number(row.physicalCount);
      const currentFactor = Number(current.countToBase ?? 1);
      const currentUnit = String(current.baseUnit || current.unit || "unit");
      const countedUnit = String(row.baseUnit || "unit");

      if (!Number.isFinite(before) || before < 0 || !Number.isFinite(countedSystem) || countedSystem < 0) {
        throw new Error("A stocktake row has no verified non-negative system balance.");
      }
      if (before !== countedSystem) {
        throw new Error("Stock changed after this count was submitted. Request a recount before approval.");
      }
      if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(currentFactor) || currentFactor <= 0
        || factor !== currentFactor || currentUnit !== countedUnit) {
        throw new Error("The SKU unit or conversion changed after this count was submitted. Request a recount.");
      }
      if (!Number.isFinite(physicalCount) || physicalCount < 0) {
        throw new Error("A stocktake row contains an invalid physical count.");
      }
      const physical = physicalCount * factor;
      if (!Number.isFinite(physical) || physical < 0) {
        throw new Error("A stocktake row produces an invalid base-unit quantity.");
      }
      return { row, before, physical, delta: physical - before, currentUnit };
    });

    const movementRefs = rows.map(row => doc(collection(db, "stores", store, "inventory", row.itemId, "movements")));
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));

    validated.forEach((entry, index) => {
      if (entry.delta === 0) return;
      tx.update(inventoryRefs[index], {
        stockOnHand: entry.physical,
        updatedAt: serverTimestamp(),
        updatedBy: actorUid
      });
      tx.set(movementRefs[index], {
        type: "approved_stocktake",
        quantityBefore: entry.before,
        quantityChange: entry.delta,
        quantityAfter: entry.physical,
        enteredQuantity: entry.row.physicalCount,
        enteredUnit: entry.row.countUnit || entry.currentUnit,
        baseUnit: entry.currentUnit,
        reason: "Approved stocktake " + stocktakeId,
        stocktakeId,
        actorUid,
        managerApprovalUid: actorUid,
        createdAt: serverTimestamp()
      });
    });

    tx.update(countRef, {
      status: "approved",
      approvedBy: actorUid,
      approvedAt: serverTimestamp()
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "stocktake",
      entityId: stocktakeId,
      action: "stocktake_approved",
      actorUid,
      oldValue: { status: "pending" },
      newValue: {
        status: "approved",
        skuCount: rows.length,
        changedSkuCount: validated.filter(entry => entry.delta !== 0).length
      },
      details: { stocktakeId },
      sourceModule: "inventory",
      createdAt: serverTimestamp()
    }));

    return {
      status: "approved",
      skuCount: rows.length,
      changedSkuCount: validated.filter(entry => entry.delta !== 0).length
    };
  });
}
