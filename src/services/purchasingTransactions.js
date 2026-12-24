import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";

export async function receivePurchaseOrderLine({
  db, store, orderId, lineIndex, productId, quantity, receiptId, actorUid
}) {
  const amount = Number(quantity);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Received quantity must be greater than zero.");
  }
  if (!receiptId) throw new Error("A receipt ID is required.");

  const base = ["stores", store, "purchasing"];
  const orderRef = doc(db, ...base, "orders", "records", orderId);
  const receiptRef = doc(db, ...base, "receipts", "records", receiptId);
  const productRef = doc(db, "stores", store, "inventory", productId);
  const movementRef = doc(
    collection(db, "stores", store, "inventory", productId, "movements")
  );

  return runTransaction(db, async tx => {
    const receiptSnap = await tx.get(receiptRef);
    if (receiptSnap.exists()) return { duplicate: true };

    const [orderSnap, productSnap] = await Promise.all([
      tx.get(orderRef), tx.get(productRef)
    ]);
    if (!orderSnap.exists()) throw new Error("Purchase order no longer exists.");
    if (!productSnap.exists()) throw new Error("Inventory product no longer exists.");

    const order = orderSnap.data();
    const line = order.lines?.[lineIndex];
    if (!line || line.productId !== productId) {
      throw new Error("Purchase order line changed. Refresh and try again.");
    }

    const outstanding = Number(line.orderedQty) - Number(line.receivedQty || 0);
    if (amount > outstanding) {
      throw new Error("Received quantity exceeds the latest outstanding quantity.");
    }

    const stock = productSnap.data().stockOnHand;
    if (typeof stock !== "number" || !Number.isFinite(stock)) {
      throw new Error("This product has no verified stock balance. Complete a physical stocktake first.");
    }

    const newLines = order.lines.map((item, index) =>
      index === lineIndex
        ? { ...item, receivedQty: Number(item.receivedQty || 0) + amount }
        : item
    );
    const complete = newLines.every(
      item => Number(item.receivedQty || 0) >= Number(item.orderedQty)
    );
    const anyReceived = newLines.some(item => Number(item.receivedQty || 0) > 0);
    const newStock = stock + amount;

    tx.update(productRef, {
      stockOnHand: newStock,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid || null
    });
    tx.update(orderRef, {
      lines: newLines,
      status: complete ? "received" : anyReceived ? "partially_received" : "ordered",
      updatedAt: serverTimestamp(),
      updatedBy: actorUid || null
    });
    tx.set(movementRef, {
      type: "purchase_receipt",
      quantityBefore: stock,
      quantityChange: amount,
      quantityAfter: newStock,
      reason: `Purchase receipt · ${order.supplierName || order.supplier || ""}${order.reference ? " · " + order.reference : ""}`,
      purchaseOrderId: orderId,
      receiptId,
      actorUid: actorUid || null,
      createdAt: serverTimestamp()
    });
    tx.set(receiptRef, {
      receiptId,
      purchaseOrderId: orderId,
      supplierId: order.supplierId || null,
      supplierName: order.supplierName || order.supplier || "",
      productId,
      productName: line.productName || "",
      lineIndex,
      quantity: amount,
      unitCost: Number(line.unitCost || 0),
      totalCost: amount * Number(line.unitCost || 0),
      actorUid: actorUid || null,
      createdAt: serverTimestamp()
    });

    return { duplicate: false, stock: newStock, status: complete ? "received" : "partially_received" };
  });
}

export async function recordSupplierPayment({
  db, store, billId, amount, paymentId, paymentDate, method, reference, actorUid
}) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("Payment must be greater than zero.");
  }
  if (!paymentId) throw new Error("A payment ID is required.");

  const billRef = doc(db, "stores", store, "purchasing", "bills", "records", billId);
  const paymentRef = doc(db, "stores", store, "purchasing", "payments", "records", paymentId);

  return runTransaction(db, async tx => {
    const [paymentSnap, billSnap] = await Promise.all([
      tx.get(paymentRef), tx.get(billRef)
    ]);
    if (paymentSnap.exists()) return { duplicate: true };
    if (!billSnap.exists()) throw new Error("Supplier bill not found.");

    const bill = billSnap.data();
    const total = Number(bill.amount);
    const paid = Number(bill.paidAmount || 0);
    const outstanding = total - paid;
    if (!Number.isFinite(total) || total <= 0 || value > outstanding + 0.000001) {
      throw new Error("Payment exceeds the bill's outstanding balance.");
    }

    const newPaid = paid + value;
    tx.update(billRef, {
      paidAmount: newPaid,
      balance: Math.max(0, total - newPaid),
      status: newPaid >= total - 0.000001 ? "paid" : "partially_paid",
      updatedAt: serverTimestamp(),
      updatedBy: actorUid || null
    });
    tx.set(paymentRef, {
      billId,
      supplierId: bill.supplierId || null,
      supplierName: bill.supplierName || "",
      amount: value,
      paymentDate: paymentDate || null,
      method: method || "",
      reference: reference || "",
      actorUid: actorUid || null,
      createdAt: serverTimestamp()
    });

    return { duplicate: false, balance: Math.max(0, total - newPaid) };
  });
}
