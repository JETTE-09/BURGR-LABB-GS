import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireText } from "./recordValidation.js";

const SAFE_PAYMENT_ID = /^[A-Za-z0-9_-]{8,128}$/;
const SAFE_CHECK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PAYMENT_TYPES = new Set(["cash", "card", "gcash", "maya", "qrph", "grabfood", "foodpanda"]);
const roundMoney = value => Number(Number(value).toFixed(2));

function normalizeTender(payment, amountApplied) {
  const type = String(payment?.type || "").trim().toLowerCase();
  if (!PAYMENT_TYPES.has(type)) throw new Error("Select a supported payment method.");
  const amountTendered = Number(payment?.amountTendered);
  if (!Number.isFinite(amountTendered) || amountTendered <= 0) {
    throw new Error("Enter a valid tender amount.");
  }
  const changeDue = type === "cash" ? roundMoney(Math.max(0, amountTendered - amountApplied)) : 0;
  if (type === "cash" && amountTendered < amountApplied) {
    throw new Error("Cash tender must cover the amount being paid.");
  }
  if (type !== "cash" && Math.abs(amountTendered - amountApplied) > 0.01) {
    throw new Error("Non-cash tender must exactly match the amount being paid.");
  }
  const referenceNumber = String(payment?.referenceNumber || "").trim();
  const network = String(payment?.network || "").trim();
  const last4 = String(payment?.last4 || "").trim();
  const approvalCode = String(payment?.approvalCode || "").trim();
  const platformOrderId = String(payment?.platformOrderId || "").trim();
  if (["gcash", "maya", "qrph"].includes(type) && !referenceNumber) {
    throw new Error("An e-wallet / QR Ph reference number is required.");
  }
  if (type === "card" && (!network || !/^\d{4}$/.test(last4) || !approvalCode)) {
    throw new Error("Card network, last four digits and approval code are required.");
  }
  if (["grabfood", "foodpanda"].includes(type) && !platformOrderId) {
    throw new Error("The delivery platform order reference is required.");
  }
  return {
    type, amountTendered: roundMoney(amountTendered), amountApplied: roundMoney(amountApplied),
    changeDue, referenceNumber: referenceNumber || null, network: network || null,
    last4: last4 || null, approvalCode: approvalCode || null,
    platformOrderId: platformOrderId || null
  };
}


function buildLedgerLines(items) {
  return items.map(item => {
    const modifiers = [
      ...(item.modifiers || []).map(modifier => ({
        name: String(modifier.name || ""),
        price: roundMoney(Number(modifier.priceDelta ?? modifier.price ?? 0))
      })),
      ...(item.addOns || []).map(addOn => ({
        name: String(addOn.name || "Add-on"),
        price: roundMoney(Number(addOn.price || 0) * Number(addOn.quantity || 0))
      }))
    ];
    const modifierPrice = roundMoney(modifiers.reduce((sum, row) => sum + row.price, 0));
    const baseUnitPrice = roundMoney(Number(item.basePrice ?? item.price ?? 0));
    const recipeCost = (item.recipe || []).reduce((sum, part) =>
      sum + Number(part.quantity || 0) * Number(part.unitCost || 0), 0);
    const cogsComplete = Array.isArray(item.recipe) && item.recipe.length > 0 &&
      item.recipe.every(part => part.unitCost !== undefined && part.unitCost !== null &&
        Number.isFinite(Number(part.unitCost)) && Number(part.unitCost) >= 0);
    return {
      productId: item.productId || item.id || null,
      name: String(item.name || item.productName || "Item"),
      quantity: Number(item.quantity),
      unitPrice: baseUnitPrice,
      modifierPrice,
      unitCogs: cogsComplete ? roundMoney(recipeCost) : null,
      lineGross: roundMoney(Number(item.quantity) * (baseUnitPrice + modifierPrice)),
      modifiers,
      recipeCostBasis: (item.recipe || []).map(part => ({
        ingredientId: part.ingredientId || null,
        ingredientName: String(part.ingredientName || ""),
        quantity: Number(part.quantity || 0),
        unitCost: Number(part.unitCost || 0),
        unit: part.unit || null
      }))
    };
  });
}

function buildLedgerTenders(paymentRows) {
  return paymentRows.map(row => ({
    type: row.type,
    amount: roundMoney(Number(row.amountApplied)),
    amountTendered: roundMoney(Number(row.amountTendered)),
    changeDue: roundMoney(Number(row.changeDue || 0)),
    feeAmount: 0,
    netExpectedPayout: roundMoney(Number(row.amountApplied)),
    referenceNumber: row.referenceNumber || null,
    network: row.network || null,
    last4: row.last4 || null,
    approvalCode: row.approvalCode || null,
    platformOrderId: row.platformOrderId || null,
    terminalId: row.terminalId || null,
    shiftId: row.shiftId || null,
    cashierId: row.actorUid || row.createdBy || null,
    accountId: null,
    paymentId: row.paymentId
  }));
}

/**
 * Captures one idempotent tender across one or more split checks.
 * All check balances, the parent sale balance, payment history, cash drawer event,
 * and final immutable Sales Ledger header are committed atomically.
 */
export async function settlePosSplitCheckPayment({
  db, store, actorUid, orderId, paymentId, allocations, payment,
  shiftId = null, terminalId = null
}) {
  assertStoreId(store);
  const actor = requireActorUid(actorUid, "A signed-in POS operator");
  const order = requireText(orderId, "Sales order ID");
  const id = requireText(paymentId, "Payment idempotency key");
  if (!SAFE_PAYMENT_ID.test(id)) {
    throw new Error("Payment idempotency keys must be 8–128 letters, numbers, underscores or hyphens.");
  }
  if (!Array.isArray(allocations) || allocations.length === 0) {
    throw new Error("Allocate this payment to at least one split check.");
  }
  const normalized = allocations.map(row => ({
    checkId: requireText(row?.checkId, "Split check ID"),
    amountApplied: roundMoney(Number(row?.amountApplied))
  }));
  if (normalized.some(row => !Number.isFinite(row.amountApplied) || row.amountApplied <= 0)) {
    throw new Error("Every check allocation must be a positive amount.");
  }
  if (normalized.some(row => !SAFE_CHECK_ID.test(row.checkId))) {
    throw new Error("Split-check IDs contain unsupported characters.");
  }
  const checkIds = normalized.map(row => row.checkId);
  if (new Set(checkIds).size !== checkIds.length) {
    throw new Error("Allocate a check only once per payment.");
  }
  const amountApplied = roundMoney(normalized.reduce((sum, row) => sum + row.amountApplied, 0));
  const tender = normalizeTender(payment, amountApplied);
  const saleRef = doc(db, "stores", store, "sales", order);
  const planRef = doc(db, "stores", store, "sales", order, "splitCheckPlans", "current");
  const paymentRef = doc(db, "stores", store, "sales", order, "payments", id);
  const checkRefs = normalized.map(row =>
    doc(db, "stores", store, "sales", order, "splitChecks", row.checkId)
  );
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));
  const ledgerRef = doc(db, "stores", store, "finance", "salesLedger", "records", order);
  const ledgerCounterRef = doc(db, "stores", store, "finance", "documentCounters", "records", "salesInvoice");
  const cash = tender.type === "cash";
  const shift = String(shiftId || "").trim();
  const terminal = String(terminalId || "").trim();
  if (cash && (!SAFE_CHECK_ID.test(shift) || !terminal)) {
    throw new Error("Cash split-check payments require an active cashier shift and terminal.");
  }
  const cashShiftRef = cash
    ? doc(db, "stores", store, "finance", "cashSessions", "records", shift)
    : null;
  const cashMovementId = cash ? `pos_tender_${shift}_${id}` : null;
  const cashMovementRef = cash
    ? doc(db, "stores", store, "finance", "cashMovements", "records", cashMovementId)
    : null;

  return runTransaction(db, async transaction => {
    const [saleSnapshot, planSnapshot, paymentSnapshot,
      ledgerCounterSnapshot, cashShiftSnapshot, cashMovementSnapshot,
      ...checkSnapshots] = await Promise.all([
        transaction.get(saleRef), transaction.get(planRef), transaction.get(paymentRef),
        transaction.get(ledgerCounterRef),
        cash ? transaction.get(cashShiftRef) : Promise.resolve(null),
        cash ? transaction.get(cashMovementRef) : Promise.resolve(null),
        ...checkRefs.map(ref => transaction.get(ref))
      ]);
    if (paymentSnapshot.exists()) {
      throw new Error("This payment reference has already been used. Do not submit the tender again.");
    }
    if (!saleSnapshot.exists() || !planSnapshot.exists()) {
      throw new Error("The POS order or its split-check plan no longer exists.");
    }
    const sale = saleSnapshot.data();
    const plan = planSnapshot.data();
    const priorPayments = [];
    const seenPaymentIds = new Set();
    let previousPaymentId = String(sale.lastPaymentId || "").trim();
    while (previousPaymentId) {
      if (!SAFE_PAYMENT_ID.test(previousPaymentId) || seenPaymentIds.has(previousPaymentId) ||
          priorPayments.length >= 200) {
        throw new Error("The order payment history chain is invalid or exceeds the safe settlement limit.");
      }
      seenPaymentIds.add(previousPaymentId);
      const previousRef = doc(db, "stores", store, "sales", order, "payments", previousPaymentId);
      const previousSnapshot = await transaction.get(previousRef);
      if (!previousSnapshot.exists()) {
        throw new Error("A prior captured payment is missing from the order payment history.");
      }
      const previous = previousSnapshot.data();
      if (previous.salesOrderId !== order || previous.settlementType !== "split_check" ||
          previous.status !== "captured") {
        throw new Error("A prior order payment is not a valid captured split-check tender.");
      }
      priorPayments.push({ paymentId: previousPaymentId, ...previous });
      previousPaymentId = String(previous.previousPaymentId || "").trim();
    }
    priorPayments.reverse();
    const cashShift = cash ? cashShiftSnapshot?.data() : null;
    if (cash && (!cashShiftSnapshot?.exists() || cashShift.status !== "open" ||
        cashShift.cashierUid !== actor || cashShift.terminalId !== terminal ||
        cashMovementSnapshot?.exists())) {
      throw new Error("Cash payment requires the signed-in cashier's open terminal shift. Refresh Cash Management and try again.");
    }
    if (sale.sourceModule !== "pos" || sale.storeId !== store || plan.status !== "active") {
      throw new Error("This is not an active POS split-check order.");
    }
    if (sale.paymentStatus === "paid" || Number(sale.balanceDue) <= 0) {
      throw new Error("This order has already been fully paid.");
    }
    if (plan.orderId !== order || !Array.isArray(plan.checkIds)) {
      throw new Error("The split-check plan is invalid.");
    }

    const updates = [];
    const checkAllocations = {};
    for (let index = 0; index < normalized.length; index += 1) {
      const allocation = normalized[index];
      const checkSnapshot = checkSnapshots[index];
      if (!checkSnapshot.exists() || !plan.checkIds.includes(allocation.checkId)) {
        throw new Error("A selected split check is not part of this order.");
      }
      const check = checkSnapshot.data();
      if (check.orderId !== order || check.paymentStatus === "paid") {
        throw new Error("A selected split check is already paid or belongs to another order.");
      }
      const priorPaid = Number(check.paidAmount || 0);
      const checkTotal = Number(check.total);
      if (!Number.isFinite(priorPaid) || !Number.isFinite(checkTotal) ||
          priorPaid < 0 || priorPaid > checkTotal) {
        throw new Error("A split check has an invalid balance and cannot accept payment.");
      }
      const nextPaid = roundMoney(priorPaid + allocation.amountApplied);
      if (nextPaid > checkTotal) throw new Error("Payment exceeds the remaining balance on a split check.");
      const balanceDue = roundMoney(checkTotal - nextPaid);
      updates.push({
        ref: checkRefs[index], checkId: allocation.checkId,
        paidAmount: nextPaid, balanceDue,
        paymentStatus: balanceDue === 0 ? "paid" : "partially_paid"
      });
      checkAllocations[allocation.checkId] = allocation.amountApplied;
    }

    const saleTotal = roundMoney(Number(sale.total));
    const priorSalePaid = roundMoney(Number(sale.paidAmount || 0));
    const nextSalePaid = roundMoney(priorSalePaid + amountApplied);
    if (!Number.isFinite(saleTotal) || nextSalePaid > saleTotal ||
        Math.abs(amountApplied - updates.reduce((sum, row) => sum +
          (row.paidAmount - Number(checkSnapshots[normalized.findIndex(x => x.checkId === row.checkId)].data().paidAmount || 0)), 0)) > 0.01) {
      throw new Error("The payment allocation does not reconcile to the order.");
    }
    const balanceDue = roundMoney(saleTotal - nextSalePaid);
    if (nextSalePaid > saleTotal || amountApplied > Number(sale.balanceDue) + 0.01) {
      throw new Error("Payment exceeds the remaining order balance.");
    }

    const now = serverTimestamp();
    const metadata = buildRecordMetadata({ actorUid: actor, timestamp: now });
    transaction.set(paymentRef, {
      paymentId: id, salesOrderId: order, orderNumber: sale.orderNumber || order,
      previousPaymentId: sale.lastPaymentId || null,
      ...tender, checkIds: normalized.map(row => row.checkId), checkAllocations,
      shiftId: cash ? shift : null, terminalId: cash ? terminal : null,
      settlementType: "split_check", status: "captured", actorUid: actor,
      sourceModule: "pos", ...metadata
    });
    if (cash) {
      transaction.update(cashShiftRef, {
        cashSales: roundMoney((Number(cashShift.cashSales) || 0) + tender.amountApplied),
        lastPosPaymentId: id, lastPosPaymentOrderId: order,
        updatedAt: now, updatedBy: actor
      });
      transaction.set(cashMovementRef, {
        type: "pos_tender", orderId: order, paymentId: id,
        amountApplied: tender.amountApplied, cashTendered: tender.amountTendered,
        changeDue: tender.changeDue, shiftId: shift, terminalId: terminal,
        actorUid: actor, sourceModule: "pos", ...metadata
      });
    }
    for (const update of updates) {
      transaction.update(update.ref, {
        paidAmount: update.paidAmount, balanceDue: update.balanceDue,
        paymentStatus: update.paymentStatus, lastPaymentId: id,
        updatedAt: now, updatedBy: actor, actorUid: actor
      });
    }
    transaction.update(saleRef, {
      paidAmount: nextSalePaid, balanceDue,
      paymentStatus: balanceDue === 0 ? "paid" : "partially_paid",
      paymentMethod: tender.type, lastPaymentId: id,
      paidAt: balanceDue === 0 ? now : (sale.paidAt || null),
      updatedAt: now, updatedBy: actor, actorUid: actor
    });

    let ledgerPosted = false;
    if (balanceDue === 0) {
      if (!Array.isArray(sale.items) || sale.items.length === 0) {
        throw new Error("The paid POS order has no immutable item snapshots for Sales Ledger posting.");
      }
      const allPayments = [...priorPayments, {
        paymentId: id, ...tender, shiftId: cash ? shift : null,
        terminalId: cash ? terminal : null
      }];
      const ledgerTenders = buildLedgerTenders(allPayments);
      const ledgerTenderTotal = roundMoney(ledgerTenders.reduce((sum, row) => sum + row.amount, 0));
      if (Math.abs(ledgerTenderTotal - saleTotal) > 0.01) {
        throw new Error("Captured tender history does not reconcile to the fully paid POS order.");
      }
      const ledgerLines = buildLedgerLines(sale.items);
      const grossSales = roundMoney(ledgerLines.reduce((sum, row) => sum + row.lineGross, 0));
      const totalCogs = ledgerLines.every(row => row.unitCogs !== null)
        ? roundMoney(ledgerLines.reduce((sum, row) => sum + row.unitCogs * row.quantity, 0))
        : null;
      const counter = Number(ledgerCounterSnapshot.data()?.lastNumber || 0) + 1;
      const businessDate = sale.businessDate ||
        (sale.createdAt?.toDate ? sale.createdAt.toDate().toISOString().slice(0, 10) :
          new Date().toISOString().slice(0, 10));
      const tenderShiftIds = [...new Set(ledgerTenders.map(row => row.shiftId).filter(Boolean))];
      const tenderTerminalIds = [...new Set(ledgerTenders.map(row => row.terminalId).filter(Boolean))];
      transaction.set(ledgerRef, {
        transactionId: order, sourceSaleId: order,
        ledgerDocumentNumber: "BL-" + String(counter).padStart(8, "0"),
        documentSequence: counter, documentType: "internal_sales_record",
        terminalId: tenderTerminalIds.length === 1 ? tenderTerminalIds[0] : null,
        shiftId: tenderShiftIds.length === 1 ? tenderShiftIds[0] : null,
        zCounter: null, openedAt: sale.createdAt || null, paidAt: now,
        cashierId: actor, serverId: sale.createdBy || null,
        tableId: sale.tableNumber || null, customerId: sale.guestId || null,
        customerName: sale.customerName || null, status: "completed",
        channel: sale.channel || sale.serviceType || "POS",
        lines: ledgerLines, grossSales,
        promoDiscount: roundMoney(Number(sale.discountAmount || 0)),
        statutoryDiscount: 0, netSales: saleTotal,
        deliveryFee: 0, serviceCharge: 0, tips: 0, amountDue: saleTotal,
        taxBreakdown: sale.taxBreakdown || { status: "not_configured", amount: null },
        discounts: { promo: roundMoney(Number(sale.discountAmount || 0)), statutory: 0 },
        totalCogs, cogsComplete: totalCogs !== null,
        grossProfit: totalCogs !== null ? roundMoney(saleTotal - totalCogs) : null,
        tenders: ledgerTenders, tenderTotal: ledgerTenderTotal,
        grossTender: ledgerTenderTotal, merchantFees: 0,
        netExpectedPayout: roundMoney(ledgerTenders.reduce((sum, row) => sum + row.netExpectedPayout, 0)),
        businessDate, sourceModule: "pos", schemaVersion: 1, correctionOf: null,
        ...buildRecordMetadata({ actorUid: actor, timestamp: now })
      });
      transaction.set(ledgerCounterRef, {
        lastNumber: counter, updatedAt: now, updatedBy: actor
      }, { merge: true });
      ledgerPosted = true;
    }

    transaction.set(auditRef, buildAuditRecord({
      action: "pos_split_check_payment_captured", entityType: "sales_order",
      entityId: order, actorUid: actor, sourceModule: "pos", createdAt: now,
      details: {
        orderNumber: sale.orderNumber || order, paymentId: id,
        paymentMethod: tender.type, amountApplied, amountTendered: tender.amountTendered,
        changeDue: tender.changeDue, checkAllocations, paidAmount: nextSalePaid,
        balanceDue, paymentStatus: balanceDue === 0 ? "paid" : "partially_paid",
        cashShiftId: cash ? shift : null, ledgerPosted
      }
    }));
    return {
      orderId: order, paymentId: id, amountApplied, amountTendered: tender.amountTendered,
      changeDue: tender.changeDue, paidAmount: nextSalePaid, balanceDue,
      paymentStatus: balanceDue === 0 ? "paid" : "partially_paid",
      cashShiftId: cash ? shift : null, ledgerPosted,
      checks: updates.map(({ checkId, paidAmount, balanceDue: due, paymentStatus }) =>
        ({ checkId, paidAmount, balanceDue: due, paymentStatus }))
    };
  });
}
