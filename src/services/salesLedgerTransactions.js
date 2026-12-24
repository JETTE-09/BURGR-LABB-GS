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
  const unitPrice = money(item.price ?? item.unitPrice, "Unit price");
  const recipeCost = (Array.isArray(item.recipe) ? item.recipe : []).reduce((sum, part) => {
    const qty = Number(part.quantity || 0);
    const cost = Number(part.unitCost ?? part.costPerUnit ?? 0);
    return sum + (Number.isFinite(qty) && qty > 0 && Number.isFinite(cost) && cost >= 0 ? qty*cost : 0);
  }, 0);
  const hasCost = (item.unitCogs !== undefined && item.unitCogs !== null && Number.isFinite(Number(item.unitCogs)) && Number(item.unitCogs) >= 0) || (Array.isArray(item.recipe) && item.recipe.length > 0 && item.recipe.every(p => { const cost=p.unitCost ?? p.costPerUnit; return cost !== undefined && cost !== null && Number.isFinite(Number(cost)) && Number(cost) >= 0; }));
  const unitCogs = hasCost ? money(item.unitCogs ?? recipeCost, "Unit COGS") : null;
  const modifiers = (Array.isArray(item.modifiers) ? item.modifiers : []).map(m => ({
    name: text(m.name), price: money(m.price || 0, "Modifier price")
  }));
  const modifierPrice = round(modifiers.reduce((sum,m)=>sum+m.price,0));
  return {
    productId: item.id || item.productId || null,
    name: text(item.name || item.productName || "Item"),
    quantity, unitPrice, modifierPrice, unitCogs,
    lineGross: round(quantity*(unitPrice+modifierPrice)),
    modifiers,
    recipeCostBasis: Array.isArray(item.recipe) ? item.recipe.map(p => ({
      ingredientId: p.ingredientId || null, ingredientName: text(p.ingredientName),
      quantity: Number(p.quantity || 0), unitCost: Number(p.unitCost ?? p.costPerUnit ?? 0),
      unit: p.unit || null
    })) : []
  };
}

/** Posts one immutable settlement snapshot. The sale/order document is never rewritten. */
export async function postSaleToLedger({
  db, store, saleId, tenders, actorUid, terminalId, shiftId = null,
  channel = null, guestCount = null, deliveryFee = 0, serviceCharge = 0,
  tips = 0, discountBreakdown = {}, taxBreakdown = {}, customerId = null,
  businessDate = new Date().toISOString().slice(0,10), invoicePrefix = "BL"
}) {
  if (!text(actorUid) || !text(saleId) || !text(terminalId)) throw new Error("Sale, terminal and signed-in cashier are required.");
  if (!Array.isArray(tenders) || !tenders.length) throw new Error("At least one tender is required.");
  const tenderLines = tenders.map(tenderSnapshot);
  const cashAmount = round(tenderLines.filter(t=>t.type==="cash").reduce((s,t)=>s+t.amount,0));
  const tenderTotal = round(tenderLines.reduce((s,t)=>s+t.amount,0));
  const saleRef = ref(db, `stores/${store}/sales/${saleId}`);
  const ledgerRef = ref(db, `stores/${store}/finance/salesLedger/records/${saleId}`);
  const counterRef = ref(db, `stores/${store}/finance/documentCounters/records/salesInvoice`);
  const shiftRef = shiftId ? ref(db, `stores/${store}/finance/cashSessions/records/${shiftId}`) : null;
  let result;
  await runTransaction(db, async tx => {
    const [saleSnap, ledgerSnap, counterSnap, shiftSnap] = await Promise.all([
      tx.get(saleRef), tx.get(ledgerRef), tx.get(counterRef),
      ...(shiftRef ? [tx.get(shiftRef)] : [])
    ]);
    if (!saleSnap.exists()) throw new Error("The POS sale no longer exists.");
    if (ledgerSnap.exists()) throw new Error("This sale already has a posted ledger transaction.");
    const sale = saleSnap.data();
    if (["cancelled","voided"].includes(String(sale.status||"").toLowerCase()))
      throw new Error("A cancelled or voided order cannot be settled.");
    const lines = (sale.items || []).map(lineSnapshot);
    if (!lines.length) throw new Error("The sale has no line items.");
    const grossSales = round(lines.reduce((sum,line)=>sum+line.lineGross,0));
    const promoDiscount = money(discountBreakdown.promo || sale.discountAmount || 0, "Promo discount");
    const statutoryDiscount = money(discountBreakdown.statutory || 0, "Statutory discount");
    const delivery = money(deliveryFee, "Delivery fee");
    const charge = money(serviceCharge, "Service charge");
    const tip = money(tips, "Tips");
    const netSales = round(grossSales-promoDiscount-statutoryDiscount);
    const amountDue = round(netSales+delivery+charge+tip);
    if (promoDiscount+statutoryDiscount > grossSales+0.001) throw new Error("Discounts cannot exceed gross food sales.");
    if (Math.abs(tenderTotal-amountDue)>0.01) throw new Error("Tender total must exactly match the amount due.");
    if (cashAmount > 0) {
      if (!shiftRef || !shiftSnap?.exists() || shiftSnap.data().status !== "open")
        throw new Error("Cash tender requires an active cashier shift.");
      if (shiftSnap.data().terminalId !== terminalId)
        throw new Error("The active cash shift belongs to another terminal.");
    }
    const previous = Number(counterSnap.data()?.lastNumber || 0);
    const documentNumber = previous+1;
    const cogsComplete = lines.every(line => line.unitCogs !== null);
    const cogs = cogsComplete ? round(lines.reduce((sum,line)=>sum+line.unitCogs*line.quantity,0)) : null;
    const id = saleId;
    const header = {
      transactionId: id, sourceSaleId: saleId,
      ledgerDocumentNumber: `${text(invoicePrefix)||"BL"}-${String(documentNumber).padStart(8,"0")}`,
      documentSequence: documentNumber, documentType: "internal_sales_record",
      terminalId, shiftId: shiftId || null, zCounter: null,
      openedAt: sale.createdAt || null, paidAt: serverTimestamp(),
      cashierId: actorUid, serverId: sale.createdBy || null,
      tableId: sale.tableNumber || null, customerId: customerId || sale.guestId || null,
      customerName: sale.customerName || null,
      status: "completed", channel: channel || sale.serviceType || "POS",
      guestCount: Number.isInteger(guestCount) && guestCount>0 ? guestCount : null,
      lines, grossSales, promoDiscount, statutoryDiscount,
      netSales, deliveryFee: delivery, serviceCharge: charge, tips: tip, amountDue,
      taxBreakdown: taxBreakdown || {}, discounts: discountBreakdown || {},
      totalCogs: cogs, cogsComplete, grossProfit: cogsComplete ? round(netSales-cogs) : null,
      tenders: tenderLines, tenderTotal,
      grossTender: tenderTotal,
      merchantFees: round(tenderLines.reduce((s,t)=>s+t.feeAmount,0)),
      netExpectedPayout: round(tenderLines.reduce((s,t)=>s+t.netExpectedPayout,0)),
      businessDate, createdBy: actorUid, createdAt: serverTimestamp(),
      correctionOf: null, schemaVersion: 1
    };
    tx.set(ledgerRef, header);
    tx.set(counterRef, {lastNumber:documentNumber, updatedAt:serverTimestamp(), updatedBy:actorUid}, {merge:true});
    if (cashAmount > 0) tx.update(shiftRef, {
      cashSales: round((Number(shiftSnap.data().cashSales)||0)+cashAmount),
      updatedAt: serverTimestamp()
    });
    const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
    tx.set(auditRef, {
      schemaVersion: 1,
      actorUid, actorRoleAtTime: "manager", approverManagerId: null,
      module: "FINANCE", actionCode: "finance.sale_posted_to_ledger",
      severity: "INFO", targetRecordId: id, entityType: "sales_transaction",
      entityId: id, summary: "Sale posted to immutable sales ledger",
      branchId: "default", terminalId, ipAddress: null,
      businessDate, clientTimestamp: new Date().toISOString(),
      createdAt: serverTimestamp(), serverTimestamp: serverTimestamp(),
      oldValue: null,
      newValue: { documentNumber: header.ledgerDocumentNumber, grossSales, netSales, tenderTotal },
      reasonCode: null, freeTextNote: null,
      metadata: { shiftId: shiftId || null }
    });
    result = {id, documentNumber:header.ledgerDocumentNumber, documentSequence:documentNumber};
  });
  return result;
}

/** Corrections are append-only linked records; the original transaction is untouched. */
export async function appendLedgerCorrection({
  db, store, transactionId, type, amount, reason, actorUid, lines = [],
  referenceNumber = null
}) {
  const allowed = ["void","refund","credit_memo","chargeback","dispute"];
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
      createdBy:actorUid, createdAt:serverTimestamp(), schemaVersion:1
    });
    const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
    tx.set(auditRef, {
      schemaVersion: 1,
      actorUid, actorRoleAtTime: "manager", approverManagerId: null,
      module: "FINANCE", actionCode: `finance.sales_ledger_${type}`,
      severity: type === "refund" || type === "void" ? "CRITICAL" : "WARNING",
      targetRecordId: correctionRef.id, entityType: "sales_ledger_adjustment",
      entityId: correctionRef.id, summary: `Sales ledger ${type} recorded`,
      branchId: "default", terminalId: "Web-Admin", ipAddress: null,
      businessDate: new Date().toISOString().slice(0,10),
      clientTimestamp: new Date().toISOString(),
      createdAt: serverTimestamp(), serverTimestamp: serverTimestamp(),
      oldValue: null, newValue: { transactionId, amount: value },
      reasonCode: type, freeTextNote: text(reason),
      metadata: {}
    });
  });
  return correctionRef.id;
}
