import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { resolveInventoryUnitCost } from "./inventoryCosting.js";
import { requireActorUid, requirePositiveAmount, requireText } from "./recordValidation.js";

const round = value => Number(Number(value).toFixed(4));
const OPEN_PO_STATUSES = ["draft", "pending_approval", "sent", "ordered", "partially_received"];

export async function createReorderDraftTransaction({
  db, store, supplierId, itemIds, actorUid, requiredDate = null, branch = null, destinationZone = null
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  supplierId = requireText(supplierId, "Supplier");
  if (!Array.isArray(itemIds) || !itemIds.length) throw new Error("Select at least one SKU for reorder.");
  const ids = [...new Set(itemIds.map(id => String(id || "").trim()).filter(Boolean))];
  if (ids.length !== itemIds.length) throw new Error("The reorder list contains a missing or duplicate SKU.");
  const supplierRef = doc(db, "stores", store, "purchasing", "suppliers", "records", supplierId);
  const itemRefs = ids.map(id => doc(db, "stores", store, "inventory", id));
  const ordersQuery = query(
    collection(db, "stores", store, "purchasing", "orders", "records"),
    where("supplierId", "==", supplierId),
    where("status", "in", OPEN_PO_STATUSES)
  );
  const openOrdersSnapshot = await getDocs(ordersQuery);
  const openOrderRefs = openOrdersSnapshot.docs.map(order => order.ref);
  const orderRef = doc(collection(db, "stores", store, "purchasing", "orders", "records"));
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));

  return runTransaction(db, async tx => {
    const [supplierSnap, ...reads] = await Promise.all([
      tx.get(supplierRef),
      ...itemRefs.map(ref => tx.get(ref)),
      ...openOrderRefs.map(ref => tx.get(ref))
    ]);
    if (!supplierSnap.exists()) throw new Error("Selected supplier no longer exists.");
    const supplier = supplierSnap.data();
    if (supplier.active === false || (supplier.status && supplier.status !== "active")) {
      throw new Error("Selected supplier is inactive.");
    }
    const itemSnaps = reads.slice(0, itemRefs.length);
    const openOrderSnaps = reads.slice(itemRefs.length);
    if (itemSnaps.some(snap => !snap.exists())) throw new Error("A selected inventory SKU no longer exists.");

    const outstanding = new Map();
    openOrderSnaps.forEach(orderSnap => {
      if (!orderSnap.exists()) return;
      const order = orderSnap.data();
      if (!OPEN_PO_STATUSES.includes(order.status) || order.supplierId !== supplierId) return;
      (order.lines || []).forEach(line => {
        const id = String(line.productId || "");
        if (!id) return;
        const factor = Number(line.purchaseToBase || 1);
        const remaining = Math.max(0,
          Number(line.orderedQty || 0) -
          Number(line.receivedQty || 0) -
          Number(line.rejectedQty || 0) -
          Number(line.cancelledQty || 0)
        ) * (Number.isFinite(factor) && factor > 0 ? factor : 1);
        outstanding.set(id, (outstanding.get(id) || 0) + remaining);
      });
    });

    const lines = itemSnaps.map((snap, index) => {
      const item = snap.data(), itemId = ids[index];
      if (item.isMenuItem === true || item.recordType === "menu_item") {
        throw new Error("Only stock and ingredient SKUs can be reordered.");
      }
      if (item.active === false) throw new Error("Inactive SKU cannot be reordered: " + (item.name || itemId));
      if (String(item.primarySupplierId || "") !== supplierId) {
        throw new Error("Supplier mapping changed for " + (item.name || itemId) + ". Refresh reorder suggestions.");
      }
      const stock = Number(item.stockOnHand);
      if (!Number.isFinite(stock) || stock < 0) {
        throw new Error("A verified non-negative stock balance is required for " + (item.name || itemId) + ".");
      }
      const thresholdRaw = item.parWeekday ?? item.parLevel ?? item.reorderPoint ?? item.reorderLevel ?? item.reorderThreshold;
      const threshold = Number(thresholdRaw);
      if (thresholdRaw == null || thresholdRaw === "" || !Number.isFinite(threshold) || threshold < 0) {
        throw new Error("A valid par or reorder threshold is required for " + (item.name || itemId) + ".");
      }
      const suggestedBase = Math.max(0, threshold - stock - (outstanding.get(itemId) || 0));
      if (suggestedBase <= 0) {
        throw new Error("The reorder requirement has already been covered for " + (item.name || itemId) + ".");
      }
      const factor = requirePositiveAmount(item.purchaseToBase ?? item.countToBase ?? 1, "Purchase conversion");
      const baseCost = resolveInventoryUnitCost(item);
      if (baseCost === null) {
        throw new Error("A saved unit cost is missing for " + (item.name || itemId) + ". Update the inventory cost before creating a reorder draft.");
      }
      const orderedQty = round(suggestedBase / factor);
      const unitCost = round(baseCost * factor);
      return {
        productId: itemId,
        productName: item.name || itemId,
        sku: item.sku || itemId,
        orderedQty,
        receivedQty: 0,
        rejectedQty: 0,
        cancelledQty: 0,
        purchaseUnit: item.purchaseUnit || item.unit || "unit",
        purchaseToBase: factor,
        baseUnit: item.baseUnit || item.unit || "unit",
        unitCost,
        lastPaidPrice: unitCost,
        suggestedBaseQty: round(suggestedBase),
        reorderThreshold: threshold,
        stockAtSuggestion: stock,
        outstandingAtSuggestion: round(outstanding.get(itemId) || 0)
      };
    });
    const total = round(lines.reduce((sum, line) => sum + line.orderedQty * line.unitCost, 0));
    const timestamp = serverTimestamp();
    const poNumber = "PO-" + orderRef.id.slice(-8).toUpperCase();
    tx.set(orderRef, {
      poNumber,
      supplierId,
      supplierName: supplier.name || "",
      requiredDate: requiredDate || null,
      branchName: branch || null,
      destinationZone: destinationZone || null,
      lines,
      total,
      status: "draft",
      source: "auto_reorder",
      createdBy: actorUid,
      createdAt: timestamp,
      ...buildRecordMetadata({ actorUid, timestamp })
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "purchase_order",
      entityId: orderRef.id,
      action: "reorder_draft_created",
      actorUid,
      oldValue: null,
      newValue: { supplierId, supplierName: supplier.name || "", total, lineCount: lines.length, source: "auto_reorder" },
      details: { supplierId, total, lineCount: lines.length },
      sourceModule: "purchasing",
      createdAt: timestamp
    }));
    return { orderId: orderRef.id, poNumber, total, lines };
  });
}
