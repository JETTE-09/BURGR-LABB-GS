import { assertStoreId } from "../config/store.js";
import { resolveEntityId } from "../config/recordIdentity.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { calculateOrderTax } from "./orderPricing.js";
import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";

const round = value => Number(Number(value || 0).toFixed(2));
const text = value => String(value ?? "").trim();
const money = (value, label) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(label + " must be zero or greater.");
  return round(n);
};
const ref = (db, path) => doc(db, path);

function tenderSnapshot(input) {
  const type = text(input.type).toLowerCase();
  const allowed = ["cash","card","gcash","maya","qrph","house_account","grabfood","foodpanda","gift_certificate","loyalty_points","store_credit"];
  if (!allowed.includes(type)) throw new Error("Unsupported tender type: " + type);
  const amount = money(input.amount, "Tender amount");
  if (amount <= 0) throw new Error("Every tender amount must be greater than zero.");
  if (["gcash","maya","qrph"].includes(type) && !text(input.referenceNumber))
    throw new Error("An e-wallet / QR Ph reference number is required.");
  if (type === "card" && !text(input.network)) throw new Error("Select the card network.");
  if (type === "card" && !/^\d{4}$/.test(text(input.last4))) throw new Error("Card last four digits are required.");
  if (type === "card" && !text(input.approvalCode)) throw new Error("Card approval code is required.");
  if (["grabfood","foodpanda"].includes(type) && !text(input.platformOrderId))
    throw new Error("The aggregator order reference is required.");
  const fee = money(input.feeAmount || 0, "Merchant fee");
  if (fee > amount) throw new Error("Merchant fee cannot exceed the tender amount.");
  return {
    type, amount, feeAmount: fee, netExpectedPayout: round(amount-fee),
    referenceNumber: text(input.referenceNumber) || null,
    network: text(input.network) || null, last4: text(input.last4) || null,
    approvalCode: text(input.approvalCode) || null,
    batchCode: text(input.batchCode) || null,
    terminalId: text(input.terminalId) || null,
    platformOrderId: text(input.platformOrderId) || null,
    accountId: text(input.accountId) || null
  };
}

function lineSnapshot(item) {
  const quantity = Number(item.quantity || 0);
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("Sale line quantity must be a positive whole number.");
  const unitPrice = money(item.basePrice ?? item.price ?? item.unitPrice, "Unit price");
  const recipeCost = (Array.isArray(item.recipe) ? item.recipe : []).reduce((sum, part) => {
    const qty = Number(part.quantity || 0);
    const cost = Number(part.unitCost ?? part.costPerUnit ?? 0);
    return sum + (Number.isFinite(qty) && qty > 0 && Number.isFinite(cost) && cost >= 0 ? qty*cost : 0);
  }, 0);
  const hasCost = (item.unitCogs !== undefined && item.unitCogs !== null && Number.isFinite(Number(item.unitCogs)) && Number(item.unitCogs) >= 0) || (Array.isArray(item.recipe) && item.recipe.length > 0 && item.recipe.every(p => { const cost=p.unitCost ?? p.costPerUnit; return cost !== undefined && cost !== null && Number.isFinite(Number(cost)) && Number(cost) >= 0; }));
  const unitCogs = hasCost ? money(item.unitCogs ?? recipeCost, "Unit COGS") : null;
  const modifiers = (Array.isArray(item.modifiers) ? item.modifiers : []).map(m => ({
    name: text(m.name), price: money(m.priceDelta ?? m.price ?? 0, "Modifier price")
  }));
  const addOns = (Array.isArray(item.addOns) ? item.addOns : []).map(a => ({
    name: text(a.name), quantity: Math.max(0, Number(a.quantity || 0)),
    price: money(a.price || 0, "Add-on price")
  }));
  const modifierPrice = round(
    modifiers.reduce((sum,m)=>sum+m.price,0) +
    addOns.reduce((sum,a)=>sum+a.price*a.quantity,0)
  );
  const lineGross = money(item.gross_amount ?? quantity*(unitPrice+modifierPrice), "Line gross");
  const discountAmount = money(item.discount_amount || 0, "Line discount");
  if (discountAmount > lineGross + 0.001) throw new Error("Line discount cannot exceed line gross.");
  const netAmount = money(item.net_amount ?? lineGross-discountAmount, "Line net");
  return {
    productId: item.id || item.productId || null,
    name: text(item.name || item.productName || "Item"),
    quantity, unitPrice, modifierPrice, unitCogs,
    lineGross,
    discountAmount,
    netAmount,
    netRevenueAmount: money(item.netRevenueAmount ?? netAmount, "Line net revenue"),
    promoDiscount: money(item.promo_discount || 0, "Line promotion discount"),
    voucherDiscount: money(item.voucher_discount || 0, "Line voucher discount"),
    taxClass: item.taxClass || item.taxStatus || item.vatStatus || null,
    taxAmount: money(item.tax_amount || 0, "Line VAT amount"),
    modifiers,
    recipeCostBasis: Array.isArray(item.recipe) ? item.recipe.map(p => ({
      ingredientId: p.ingredientId || null, ingredientName: text(p.ingredientName),
      quantity: Number(p.quantity || 0), unitCost: Number(p.unitCost ?? p.costPerUnit ?? 0),
      unit: p.unit || null
    })) : []
  };
}

/** Posts an immutable settlement snapshot and synchronizes only the payment summary back to the POS sale. */
export async function postSaleToLedger({
  db, store, saleId, tenders, actorUid, terminalId, shiftId = null,
  channel = null, guestCount = null, deliveryFee = 0, serviceCharge = 0,
  tips = 0, discountBreakdown = {}, taxBreakdown = {}, customerId = null,
  businessDate = new Date().toISOString().slice(0,10), invoicePrefix = "BL"
}) {
  assertStoreId(store);
  if (!text(actorUid) || !text(saleId) || !text(terminalId)) throw new Error("Sale, terminal and signed-in cashier are required.");
  if (!Array.isArray(tenders) || !tenders.length) throw new Error("At least one tender is required.");
  const tenderLines = tenders.map(tenderSnapshot);
  const cashAmount = round(tenderLines.filter(t=>t.type==="cash").reduce((s,t)=>s+t.amount,0));
  const tenderTotal = round(tenderLines.reduce((s,t)=>s+t.amount,0));
  const transactionId = resolveEntityId("transaction", { saleId });
  if (!transactionId) throw new Error("A valid sale transaction ID is required.");
  const saleRef = doc(db, `stores/${store}/sales/${transactionId}`);
  const ledgerRef = ref(db, `stores/${store}/finance/salesLedger/records/${transactionId}`);
  const counterRef = ref(db, `stores/${store}/finance/documentCounters/records/salesInvoice`);
  const shiftRef = shiftId ? ref(db, `stores/${store}/finance/cashSessions/records/${shiftId}`) : null;
  let result;
  await runTransaction(db, async tx => {
    const [saleSnap, ledgerSnap, counterSnap, shiftSnap] = await Promise.all([
      tx.get(saleRef), tx.get(ledgerRef), tx.get(counterRef),
      ...(shiftRef ? [tx.get(shiftRef)] : [])
    ]);
    if (!saleSnap.exists()) throw new Error("The POS sale no longer exists.");
    if (ledgerSnap.exists() || saleSnap.data()?.paymentStatus === "paid" || saleSnap.data()?.ledgerRecordId) throw new Error("This sale already has a posted ledger transaction or payment.");
    const sale = saleSnap.data();
    if (["cancelled","voided"].includes(String(sale.status||"").toLowerCase()))
      throw new Error("A cancelled or voided order cannot be settled.");
    const lines = (sale.items || []).map(lineSnapshot);
    if (!lines.length) throw new Error("The sale has no line items.");
    const grossSales = round(lines.reduce((sum,line)=>sum+line.lineGross,0));
    const storedDiscounts = sale.discountBreakdown || discountBreakdown || {};
    const promoDiscount = money(
      sale.promoDiscount ?? storedDiscounts.promotionDiscount ?? storedDiscounts.promoDiscount ??
      discountBreakdown.promo ?? sale.discountAmount ?? 0, "Promotion discount"
    );
    const voucherDiscount = money(
      sale.voucherDiscount ?? storedDiscounts.voucherDiscount ?? discountBreakdown.voucher ?? 0,
      "Voucher discount"
    );
    const statutoryDiscount = money(
      sale.statutoryDiscount ?? storedDiscounts.statutoryDiscount ?? discountBreakdown.statutory ?? 0,
      "Statutory discount"
    );
    const totalDiscount = money(
      sale.discountAmount ?? (promoDiscount + voucherDiscount + statutoryDiscount),
      "Total discount"
    );
    if (totalDiscount > grossSales + 0.001) throw new Error("Discounts cannot exceed gross food sales.");
    const netCustomerSubtotal = round(lines.reduce((sum,line)=>sum+line.netAmount,0));
    if (Math.abs(netCustomerSubtotal - (grossSales - totalDiscount)) > 0.01)
      throw new Error("Line discounts do not reconcile with the POS order discount total.");
    const storedTax = sale.taxBreakdown || taxBreakdown || {};
    const normalizedTax = Object.keys(storedTax).length
      ? storedTax
      : calculateOrderTax(lines.map(line => ({ ...line, net_amount: line.netAmount })), sale.taxConfigSnapshot || {});
    const outputVat = money(normalizedTax.outputVat || 0, "Output VAT");
    const customerTaxAmount = money(
      normalizedTax.customerTaxAmount ?? sale.customerTaxAmount ?? 0,
      "Customer tax amount"
    );
    const priceTaxInclusive = normalizedTax.priceTaxInclusive !== false;
    const delivery = money(deliveryFee, "Delivery fee");
    const charge = money(serviceCharge, "Service charge");
    const tip = money(tips, "Tips");
    const netSales = money(
      sale.netRevenue ?? (netCustomerSubtotal - (priceTaxInclusive ? outputVat : 0)),
      "Net sales"
    );
    const amountDue = round(netCustomerSubtotal + customerTaxAmount + delivery + charge + tip);
    const storedOrderTotal = Number(sale.amountDue ?? sale.total);
    if (Number.isFinite(storedOrderTotal) &&
      Math.abs(storedOrderTotal - (netCustomerSubtotal + customerTaxAmount + delivery + charge + tip)) > 0.001)
      throw new Error("POS order total does not match its stored discount and tax breakdown.");
    if (tenderTotal + 0.01 < amountDue)
      throw new Error(`Tender is short by ${round(amountDue-tenderTotal).toFixed(2)}.`);
    const changeGiven = round(Math.max(0, tenderTotal - amountDue));
    if (changeGiven > cashAmount + 0.01)
      throw new Error("Any overpayment must be covered by the cash tender so change can be returned.");
    const netTendered = round(tenderTotal - changeGiven);
    if (Math.abs(netTendered-amountDue)>0.01)
      throw new Error("Net tender after change does not match the amount due.");
    const cashNet = round(Math.max(0, cashAmount - changeGiven));
    let remainingChange = changeGiven;
    const settledTenderLines = tenderLines.map(line => {
      if (line.type !== "cash" || remainingChange <= 0) return line;
      const allocatedChange = round(Math.min(line.amount, remainingChange));
      remainingChange = round(remainingChange - allocatedChange);
      return {
        ...line,
        changeGiven: allocatedChange,
        netExpectedPayout: round(line.netExpectedPayout - allocatedChange)
      };
    });
    if (remainingChange > 0.01) throw new Error("Cash change could not be allocated to the cash tender lines.");
    if (cashAmount > 0) {
      if (!shiftRef || !shiftSnap?.exists() || shiftSnap.data().status !== "open")
        throw new Error("Cash tender requires an active cashier shift.");
      if (shiftSnap.data().terminalId !== terminalId)
        throw new Error("The active cash shift belongs to another terminal.");
      if (shiftSnap.data().cashierUid && shiftSnap.data().cashierUid !== actorUid)
        throw new Error("The active cash shift belongs to another cashier.");
    }
    const previous = Number(counterSnap.data()?.lastNumber || 0);
    const documentNumber = previous+1;
    const cogsComplete = lines.every(line => line.unitCogs !== null);
    const cogs = cogsComplete ? round(lines.reduce((sum,line)=>sum+line.unitCogs*line.quantity,0)) : null;
    const id = transactionId;
    const header = {
      transactionId: id, sourceSaleId: saleId,
      ledgerDocumentNumber: `${text(invoicePrefix)||"BL"}-${String(documentNumber).padStart(8,"0")}`,
      documentSequence: documentNumber, documentType: "internal_sales_record",
      terminalId, shiftId: shiftId || null, zCounter: null,
      openedAt: sale.createdAt || null, paidAt: serverTimestamp(),
      cashierId: actorUid, serverId: sale.createdBy || null,
      tableId: sale.tableNumber || null, customerId: resolveEntityId("customer", { customerId, guestId: sale.guestId }),
      customerName: sale.customerName || null,
      status: "completed", channel: channel || sale.serviceType || "POS",
      guestCount: Number.isInteger(guestCount) && guestCount>0 ? guestCount : null,
      lines, grossSales, promoDiscount, voucherDiscount, statutoryDiscount,
      discountAmount: totalDiscount, discountBreakdown: storedDiscounts,
      netCustomerSubtotal, netSales, netRevenue: netSales,
      deliveryFee: delivery, serviceCharge: charge, tips: tip, amountDue, total: amountDue,
      taxBreakdown: normalizedTax, taxConfigSnapshot: sale.taxConfigSnapshot || {},
      outputVat, customerTaxAmount, discounts: storedDiscounts,
      totalCogs: cogs, cogsComplete, grossProfit: cogsComplete ? round(netSales-cogs) : null,
      tenders: settledTenderLines, tenderTotal,
      grossTender: tenderTotal, netTendered, changeGiven,
      cashTendered: cashAmount, cashNet,
      paymentMethod: tenderLines.length === 1 ? tenderLines[0].type : "split",
      paymentMethods: [...new Set(settledTenderLines.map(t => t.type))],
      merchantFees: round(tenderLines.reduce((s,t)=>s+t.feeAmount,0)),
      netExpectedPayout: round(settledTenderLines.reduce((s,t)=>s+t.netExpectedPayout,0)),
      businessDate, ...buildRecordMetadata({actorUid,timestamp:serverTimestamp()}),
      correctionOf: null, schemaVersion: 1
    };
    tx.set(ledgerRef, header);
    tx.update(saleRef, {
      paymentStatus: "paid",
      refundStatus: "none",
      amountRefunded: 0,
      netPaid: amountDue,
      lastRefundId: null,
      lastRefundAmount: 0,
      lastRefundMethod: null,
      lastRefundReference: null,
      lastRefundReason: null,
      lastRefundAt: null,
      lastRefundBy: null,
      amountPaid: amountDue,
      amountTendered: tenderTotal,
      changeGiven,
      balanceDue: 0,
      paymentMethod: header.paymentMethod,
      paymentMethods: header.paymentMethods,
      tenders: settledTenderLines,
      ledgerRecordId: id,
      ledgerDocumentNumber: header.ledgerDocumentNumber,
      receiptNumber: header.ledgerDocumentNumber,
      paidAt: serverTimestamp(),
      paymentUpdatedAt: serverTimestamp(),
      paymentUpdatedBy: actorUid,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
    tx.set(counterRef, {lastNumber:documentNumber, updatedAt:serverTimestamp(), updatedBy:actorUid}, {merge:true});
    if (cashAmount > 0) tx.update(shiftRef, {
      cashSales: round((Number(shiftSnap.data().cashSales)||0)+cashNet),
      updatedAt: serverTimestamp(), updatedBy: actorUid
    });
    const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
    tx.set(auditRef, buildAuditRecord({
      action:"sale_payment_posted_to_ledger", entityType:"sales_transaction",
      entityId:id, actorUid, terminalId, shiftId:shiftId||null,
      details:{documentNumber:header.ledgerDocumentNumber, grossSales, netSales, amountDue, tenderTotal, changeGiven, paymentMethods:header.paymentMethods}, sourceModule:"sales",
      createdAt:serverTimestamp()
    }));
    result = {id, documentNumber:header.ledgerDocumentNumber, documentSequence:documentNumber, paymentStatus:"paid", amountDue, amountTendered:tenderTotal, changeGiven};
  });
  return result;
}



/** Posts an append-only refund/void adjustment and synchronizes Sales and cash-drawer totals atomically. */
export async function postSaleRefundTransaction({
  db, store, transactionId, type = "refund", amount, reason, actorUid,
  refundMethod = "cash", referenceNumber = null, shiftId = null, terminalId = "default"
}) {
  assertStoreId(store);
  if (!text(actorUid)) throw new Error("An authenticated actor is required.");
  if (!text(transactionId)) throw new Error("A Sales transaction ID is required.");
  if (!["refund", "void"].includes(type)) throw new Error("Refund type must be refund or void.");
  const value = money(amount, "Refund amount");
  if (value <= 0 || !text(reason)) throw new Error("A positive refund amount and reason are required.");
  const method = text(refundMethod).toLowerCase();
  if (!["cash", "card", "gcash", "maya", "qrph", "grabfood", "foodpanda"].includes(method)) throw new Error("Unsupported refund method.");
  const reference = text(referenceNumber);
  if (method !== "cash" && !reference) throw new Error("A refund reference is required for non-cash refunds.");
  const terminal = text(terminalId) || "default";
  if (method === "cash" && !text(shiftId)) throw new Error("Cash refunds require an active cashier shift.");

  const saleRef = ref(db, `stores/${store}/sales/${transactionId}`);
  const originalRef = doc(db, `stores/${store}/finance/salesLedger/records/${transactionId}`);
  const correctionRef = doc(collection(db, `stores/${store}/finance/salesLedger/adjustments`));
  const shiftRef = method === "cash" ? doc(db, `stores/${store}/finance/cashSessions/records/${shiftId}`) : null;
  const movementRef = method === "cash" ? doc(collection(db, `stores/${store}/finance/cashMovements/records`)) : null;
  const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
  let result = null;

  await runTransaction(db, async tx => {
    const reads = await Promise.all([
      tx.get(saleRef), tx.get(originalRef),
      ...(shiftRef ? [tx.get(shiftRef)] : [])
    ]);
    const saleSnap = reads[0], originalSnap = reads[1], shiftSnap = shiftRef ? reads[2] : null;
    if (!saleSnap.exists() || !originalSnap.exists()) throw new Error("The original Sales and Ledger records must both exist.");
    const sale = saleSnap.data(), original = originalSnap.data();
    if (original.status !== "completed") throw new Error("Only a completed, posted sale can be refunded or voided.");
    if (sale.ledgerRecordId && sale.ledgerRecordId !== transactionId) throw new Error("The Sales record points to a different ledger transaction.");
    if (!(sale.paymentStatus === "paid" || sale.paymentStatus === "partially_refunded" || sale.ledgerRecordId))
      throw new Error("Only a paid sale can be refunded or voided.");
    if (["refunded", "voided"].includes(String(sale.refundStatus || "").toLowerCase())
      || ["refunded", "voided"].includes(String(sale.paymentStatus || "").toLowerCase()))
      throw new Error("This sale has already been fully refunded or voided.");

    const due = money(sale.amountDue ?? original.amountDue ?? sale.total ?? original.total, "Original amount due");
    const originalDue = Number(original.amountDue ?? original.netTendered ?? original.tenderTotal ?? 0);
    if (originalDue > 0 && Math.abs(originalDue - due) > 0.001) throw new Error("The Sales amount due does not match the original ledger amount due.");
    const priorRefunded = money(sale.amountRefunded || 0, "Previously refunded amount");
    const remaining = round(due - priorRefunded);
    if (remaining <= 0.009) throw new Error("There is no refundable balance remaining.");
    if (value > remaining + 0.001) throw new Error("Refund exceeds the remaining refundable balance.");
    if (type === "void" && Math.abs(value - remaining) > 0.001)
      throw new Error("A void must reverse the full remaining balance.");
    const newRefunded = round(priorRefunded + value);
    const fullRefund = newRefunded >= due - 0.01;
    const refundStatus = type === "void" ? "voided" : fullRefund ? "refunded" : "partially_refunded";
    const ratioBefore = priorRefunded / due, ratioAfter = newRefunded / due;
    const reversal = base => round(round(Number(base || 0) * ratioAfter) - round(Number(base || 0) * ratioBefore));
    const netSalesReversal = reversal(original.netSales ?? original.netRevenue);
    const outputVatReversal = reversal(original.outputVat ?? original.taxBreakdown?.outputVat ?? original.taxBreakdown?.outputVAT ?? original.taxBreakdown?.vatAmount);
    const customerTaxReversal = reversal(original.customerTaxAmount);
    const grossSalesReversal = reversal(original.grossSales);
    const discountReversal = reversal(original.discountAmount);
    const cogsReversal = reversal(original.totalCogs);
    const grossProfitReversal = reversal(original.grossProfit);
    const deliveryFeeReversal = reversal(original.deliveryFee);
    const serviceChargeReversal = reversal(original.serviceCharge);
    const tipsReversal = reversal(original.tips);

    if (shiftRef) {
      if (!shiftSnap?.exists() || shiftSnap.data().status !== "open")
        throw new Error("Cash refunds require an active cashier shift.");
      if (shiftSnap.data().terminalId !== terminal)
        throw new Error("The active cash shift belongs to another terminal.");
      if (shiftSnap.data().cashierUid && shiftSnap.data().cashierUid !== actorUid)
        throw new Error("The active cash shift belongs to another cashier.");
    }

    tx.set(correctionRef, {
      correctionId: correctionRef.id, transactionId, sourceSaleId: transactionId,
      type, amount: value, reason: text(reason), referenceNumber: reference || null,
      refundMethod: method, cashRefund: method === "cash" ? value : 0,
      cashMovementId: movementRef?.id || null,
      shiftId: method === "cash" ? shiftId : null, terminalId: method === "cash" ? terminal : null,
      netSalesReversal, outputVatReversal, customerTaxReversal, grossSalesReversal,
      discountReversal, cogsReversal, grossProfitReversal,
      deliveryFeeReversal, serviceChargeReversal, tipsReversal,
      status: "posted", originalDocumentNumber: original.ledgerDocumentNumber || sale.ledgerDocumentNumber || null,
      businessDate: original.businessDate || sale.businessDate || null,
      branchId: original.branchId || sale.branchId || null,
      branchName: original.branchName || sale.branchName || null,
      ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp() }), schemaVersion: 1
    });
    tx.update(saleRef, {
      paymentStatus: refundStatus, refundStatus,
      amountRefunded: newRefunded, netPaid: round(due - newRefunded),
      lastRefundId: correctionRef.id, lastRefundAmount: value,
      lastRefundMethod: method, lastRefundReference: reference || null,
      lastRefundReason: text(reason), lastRefundAt: serverTimestamp(), lastRefundBy: actorUid,
      updatedAt: serverTimestamp(), updatedBy: actorUid
    });
    if (shiftRef) {
      tx.update(shiftRef, {
        cashRefunds: round((Number(shiftSnap.data().cashRefunds) || 0) + value),
        ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp(), existing: shiftSnap.data() })
      });
      tx.set(movementRef, {
        type: "cash_refund", amount: value, cashRefund: value, reason: text(reason),
        category: "POS refund", reference: reference || correctionRef.id,
        orderId: transactionId, correctionId: correctionRef.id, shiftId, terminalId: terminal,
        actorUid, businessDate: shiftSnap.data().businessDate || sale.businessDate || null,
        ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp() })
      });
    }
    tx.set(auditRef, buildAuditRecord({
      action: `sales_ledger_${type}`, entityType: "sales_ledger_adjustment",
      entityId: correctionRef.id, actorUid, terminalId: method === "cash" ? terminal : null,
      shiftId: method === "cash" ? shiftId : null,
      details: { transactionId, amount: value, refundMethod: method, referenceNumber: reference || null,
        reason: text(reason), refundStatus, amountRefunded: newRefunded, netPaid: round(due-newRefunded),
        netSalesReversal, outputVatReversal }, sourceModule: "sales", createdAt: serverTimestamp()
    }));
    result = { adjustmentId: correctionRef.id, refundStatus, amountRefunded: newRefunded,
      netPaid: round(due-newRefunded), remainingRefundable: round(due-newRefunded) };
  });
  return result;
}

/** Non-payment ledger corrections remain append-only; refunds and voids use postSaleRefundTransaction. */
export async function appendLedgerCorrection({
  db, store, transactionId, type, amount, reason, actorUid, lines = [],
  referenceNumber = null
}) {
  assertStoreId(store);
  const allowed = ["credit_memo","chargeback","dispute"];
  if (!allowed.includes(type)) throw new Error("Unsupported correction type.");
  const value = money(amount, "Correction amount");
  if (value <= 0 || !text(reason)) throw new Error("A positive amount and reason are required.");
  const originalRef = ref(db, `stores/${store}/finance/salesLedger/records/${transactionId}`);
  const correctionRef = doc(collection(db, `stores/${store}/finance/salesLedger/adjustments`));
  await runTransaction(db, async tx => {
    const original = await tx.get(originalRef);
    if (!original.exists()) throw new Error("Original ledger transaction not found.");
    const data = original.data();
    if (type === "void" && data.status !== "completed") throw new Error("Only a completed transaction can be voided.");
    if (value > Number(data.netSales || 0)+0.01) throw new Error("Correction exceeds the original net sale.");
    tx.set(correctionRef, {
      correctionId:correctionRef.id, transactionId, type, amount:value,
      reason:text(reason), referenceNumber:text(referenceNumber)||null,
      lines, status:type==="chargeback"||type==="dispute"?"disputed":"posted",
      originalDocumentNumber:data.ledgerDocumentNumber || null,
      ...buildRecordMetadata({actorUid,timestamp:serverTimestamp()}), schemaVersion:1
    });
    const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
    tx.set(auditRef, buildAuditRecord({
      action:`sales_ledger_${type}`, entityType:"sales_ledger_adjustment",
      entityId:correctionRef.id, actorUid, details:{transactionId,amount:value,reason:text(reason)}, sourceModule:"sales",
      createdAt:serverTimestamp()
    }));
  });
  return correctionRef.id;
}
