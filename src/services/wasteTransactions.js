import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireNonNegativeAmount, requirePositiveAmount, requireText } from "./recordValidation.js";

const round = value => Number(Number(value).toFixed(4));

export async function postWasteTransaction({
  db, store, actorUid, targets, mode, itemId, itemName, quantity, unit,
  reasonCode, reasonLabel, financialBucket, expenseAccount, station = "",
  employeeId = null, employeeName = null, orderId = null, orderNumber = null,
  notes = "", lotId = null, deductionMode = "direct", source = "Manual Log"
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  mode = requireText(mode, "Waste mode");
  reasonCode = requireText(reasonCode, "Waste reason");
  if (!Array.isArray(targets) || !targets.length) throw new Error("Choose at least one inventory item to deduct.");
  const enteredQuantity = requirePositiveAmount(quantity, "Waste quantity");
  const cleanNotes = String(notes || "").trim();
  if (reasonCode === "staff_meal" && !employeeId) throw new Error("Choose the employee receiving the staff meal.");
  if (reasonCode === "delivery_damage" && !cleanNotes) throw new Error("Add receiving details for the supplier-damage record.");

  const unique = [...new Map(targets.map(line => [line.itemId, line])).values()];
  if (unique.some(line => !line.itemId || !Number.isFinite(Number(line.amount)) || Number(line.amount) <= 0)) {
    throw new Error("Waste deductions contain a missing SKU or invalid quantity.");
  }
  if (new Set(unique.map(line => line.itemId)).size !== targets.length) {
    throw new Error("Duplicate inventory deductions are not allowed.");
  }

  const root = ["stores", store];
  const wasteRef = doc(collection(db, ...root, "inventory", "waste", "records"));
  const itemRefs = unique.map(line => doc(db, ...root, "inventory", line.itemId));
  const movementRefs = unique.map(line => doc(collection(db, ...root, "inventory", line.itemId, "movements")));
  const auditRef = doc(collection(db, ...root, "auditLogs"));

  return runTransaction(db, async tx => {
    const snaps = await Promise.all(itemRefs.map(ref => tx.get(ref)));
    const verified = snaps.map((snap, index) => {
      const line = unique[index];
      if (!snap.exists()) throw new Error("An affected inventory SKU no longer exists.");
      const data = snap.data();
      const before = Number(data.stockOnHand);
      const amount = requirePositiveAmount(line.amount, "Waste deduction");
      if (!Number.isFinite(before) || before < 0) throw new Error((data.name || line.itemName) + " has no verified balance.");
      if (amount > before) throw new Error("Insufficient stock for " + (data.name || line.itemName) + ".");
      const unitCost = Number(data.averageCost ?? data.weightedAverageCost ?? data.costPrice ?? data.unitCost);
      if (!Number.isFinite(unitCost) || unitCost < 0) throw new Error("A saved unit cost is missing for " + (data.name || line.itemName) + ".");
      return {
        itemId: line.itemId,
        itemName: data.name || line.itemName || line.itemId,
        amount,
        unit: line.unit || data.baseUnit || data.unit || "unit",
        before,
        after: before - amount,
        baseUnit: data.baseUnit || data.unit || line.unit || "unit",
        unitCost,
        lineCost: round(amount * unitCost),
        data
      };
    });

    verified.forEach((line, index) => {
      tx.update(itemRefs[index], {
        stockOnHand: line.after,
        ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp(), existing: line.data })
      });
      tx.set(movementRefs[index], {
        type: "waste",
        reasonCode,
        reason: "Waste · " + (reasonLabel || reasonCode),
        quantityBefore: line.before,
        quantityChange: -line.amount,
        quantityAfter: line.after,
        enteredQuantity: line.amount,
        enteredUnit: line.unit,
        baseUnit: line.baseUnit,
        unitCostAtPosting: line.unitCost,
        calculatedPesoCost: line.lineCost,
        wasteRecordId: wasteRef.id,
        actorUid,
        createdAt: serverTimestamp(),
        ...(lotId ? { lotId } : {})
      });
    });

    const total = round(verified.reduce((sum, line) => sum + line.lineCost, 0));
    const record = {
      status: "posted",
      mode,
      itemId: itemId || null,
      itemName: itemName || verified[0]?.itemName || "",
      quantity: enteredQuantity,
      unit: unit || "unit",
      reasonCode,
      reasonLabel: reasonLabel || reasonCode,
      financialBucket: financialBucket || "Other",
      expenseAccount: expenseAccount || "cogs_waste",
      station,
      employeeId: reasonCode === "staff_meal" ? employeeId : null,
      employeeName: reasonCode === "staff_meal" ? employeeName : null,
      orderId: orderId || null,
      orderNumber: orderNumber || null,
      notes: cleanNotes,
      lotId: lotId || null,
      deductionMode,
      calculatedPesoCost: total,
      estimatedCost: total,
      costMethod: "moving_weighted_average_snapshot",
      costLines: verified.map(line => ({
        itemId: line.itemId, itemName: line.itemName, quantity: line.amount,
        unit: line.unit, unitCost: line.unitCost, cost: line.lineCost
      })),
      movementIds: movementRefs.map(ref => ref.id),
      loggedByUserId: actorUid,
      actorUid,
      createdAt: serverTimestamp(),
      approvalStatus: "manager_posted",
      approvedByUserId: actorUid,
      approvedAt: serverTimestamp(),
      approvalThreshold: 100,
      photoRequired: total >= 100 || ["expired_shelf_life", "delivery_damage"].includes(reasonCode),
      photoStatus: "not_configured",
      source,
      ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp() })
    };

    tx.set(wasteRef, record);
    tx.set(auditRef, buildAuditRecord({
      entityType: "waste_record",
      entityId: wasteRef.id,
      action: "inventory_waste_posted",
      actorUid,
      oldValue: null,
      newValue: {
        status: "posted", itemId: itemId || null, quantity: enteredQuantity,
        reasonCode, calculatedPesoCost: total, movementCount: movementRefs.length
      },
      details: { reasonCode, calculatedPesoCost: total, movementIds: movementRefs.map(ref => ref.id) },
      sourceModule: "inventory",
      createdAt: serverTimestamp()
    }));

    return { wasteId: wasteRef.id, calculatedPesoCost: total, movementIds: movementRefs.map(ref => ref.id) };
  });
}
