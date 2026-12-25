import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { RECEIVABLE_PURCHASE_ORDER_STATUSES, BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES, SUPPLIER_BILL_TRANSITIONS } from "../config/transactionLifecycle.js";
import { assertStoreId } from "../config/store.js";
import { resolveEntityId } from "../config/recordIdentity.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { resolveInventoryUnitCost } from "./inventoryCosting.js";
import { requireActorUid, requireNonNegativeAmount, requirePositiveAmount, requireText } from "./recordValidation.js";
const round = n => Number(Number(n || 0).toFixed(4));
const clean = value => String(value || "").trim();

function supplierCommitmentRef(db, store, supplierId) {
  return doc(db, "stores", store, "purchasing", "supplierCommitments", "records", supplierId);
}

function nextCommitmentVersion(snapshot) {
  const current = snapshot.exists() ? Number(snapshot.data().version || 0) : 0;
  if (!Number.isSafeInteger(current) || current < 0) throw new Error("Supplier commitment version is invalid.");
  return current + 1;
}

export async function createPurchaseOrderTransaction({ db, store, orderId, order, actorUid }) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  orderId = requireText(orderId, "Purchase order ID");
  const supplierId = requireText(order?.supplierId, "Supplier");
  if (!Array.isArray(order?.lines) || !order.lines.length) throw new Error("A purchase order requires at least one SKU line.");
  if (order.status !== "draft") throw new Error("New purchase orders must start as drafts.");
  const orderRef = doc(db, "stores", store, "purchasing", "orders", "records", orderId);
  const lockRef = supplierCommitmentRef(db, store, supplierId);
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));
  return runTransaction(db, async tx => {
    const [lockSnap, orderSnap] = await Promise.all([tx.get(lockRef), tx.get(orderRef)]);
    if (orderSnap.exists()) throw new Error("This purchase order ID already exists.");
    const timestamp = serverTimestamp();
    const version = nextCommitmentVersion(lockSnap);
    tx.set(lockRef, { supplierId, version, updatedBy: actorUid, updatedAt: timestamp });
    tx.set(orderRef, { ...order, createdBy: actorUid, ...buildRecordMetadata({ actorUid, timestamp }) });
    tx.set(auditRef, buildAuditRecord({
      entityType: "purchase_order", entityId: orderId, action: "po_draft_created",
      actorUid, oldValue: null,
      newValue: { supplierId, supplierName: order.supplierName || "", total: Number(order.total || 0) },
      sourceModule: "purchasing", createdAt: timestamp
    }));
    return { orderId, version };
  });
}

export async function transitionPurchaseOrderTransaction({ db, store, orderId, nextStatus, actorUid }) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  orderId = requireText(orderId, "Purchase order ID");
  if (!["pending_approval", "sent"].includes(nextStatus)) throw new Error("Unsupported purchase order transition.");
  const orderRef = doc(db, "stores", store, "purchasing", "orders", "records", orderId);
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));
  return runTransaction(db, async tx => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) throw new Error("Purchase order not found.");
    const order = orderSnap.data();
    const supplierId = requireText(order.supplierId, "Purchase order supplier");
    const lockRef = supplierCommitmentRef(db, store, supplierId);
    const lockSnap = await tx.get(lockRef);
    if (!["draft", "pending_approval"].includes(order.status)) throw new Error("This purchase order can no longer be submitted or issued.");
    if (nextStatus === "pending_approval" && order.status === "pending_approval") throw new Error("This purchase order is already awaiting approval.");
    const timestamp = serverTimestamp(), version = nextCommitmentVersion(lockSnap);
    tx.set(lockRef, { supplierId, version, updatedBy: actorUid, updatedAt: timestamp });
    tx.update(orderRef, {
      status: nextStatus,
      approvedBy: nextStatus === "sent" ? actorUid : null,
      approvedAt: nextStatus === "sent" ? timestamp : null,
      updatedAt: timestamp, updatedBy: actorUid
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "purchase_order", entityId: orderId, action: "po_" + nextStatus,
      actorUid, oldValue: { status: order.status },
      newValue: { status: nextStatus, total: Number(order.total || 0) },
      sourceModule: "purchasing", createdAt: timestamp
    }));
    return { orderId, status: nextStatus, version };
  });
}

export async function closePurchaseOrderBalanceTransaction({ db, store, orderId, actorUid }) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  orderId = requireText(orderId, "Purchase order ID");
  const orderRef = doc(db, "stores", store, "purchasing", "orders", "records", orderId);
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));
  return runTransaction(db, async tx => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) throw new Error("Purchase order not found.");
    const order = orderSnap.data();
    const supplierId = requireText(order.supplierId, "Purchase order supplier");
    const lockRef = supplierCommitmentRef(db, store, supplierId);
    const lockSnap = await tx.get(lockRef);
    if (!["sent", "ordered", "partially_received"].includes(order.status)) throw new Error("Only an open issued purchase order can be closed.");
    const lines = (order.lines || []).map(line => ({
      ...line,
      cancelledQty: round(Number(line.cancelledQty || 0) + Math.max(0,
        Number(line.orderedQty || 0) - Number(line.receivedQty || 0) -
        Number(line.rejectedQty || 0) - Number(line.cancelledQty || 0)))
    }));
    const timestamp = serverTimestamp(), version = nextCommitmentVersion(lockSnap);
    tx.set(lockRef, { supplierId, version, updatedBy: actorUid, updatedAt: timestamp });
    tx.update(orderRef, { lines, status: "closed", ...buildRecordMetadata({ actorUid, timestamp, existing: order }) });
    tx.set(auditRef, buildAuditRecord({
      entityType: "purchase_order", entityId: orderId, action: "po_balance_cancelled",
      actorUid, oldValue: { status: order.status },
      newValue: { status: "closed", lines }, sourceModule: "purchasing", createdAt: timestamp
    }));
    return { orderId, status: "closed", version };
  });
}

export async function postGoodsReceipt({db,store,orderId=null,receiptId,lines,actorUid,supplier,direct=false,invoice={},paymentMode="terms",receivedAt=new Date().toISOString(),notes="",attachments=[]}) {
  assertStoreId(store);
  receiptId=requireText(receiptId,"Receipt ID");
  actorUid=requireActorUid(actorUid);
  if(!Array.isArray(lines)||!lines.length) throw new Error("Receipt details are incomplete.");
  const root=["stores",store,"purchasing"], receiptRef=doc(db,...root,"receipts","records",receiptId);
  const orderRef=orderId?doc(db,...root,"orders","records",orderId):null;
  const normalized=lines.map(l=>{
    const received=requirePositiveAmount(l.receivedQty,"Received quantity"),rejected=requireNonNegativeAmount(l.rejectedQty??0,"Rejected quantity"),factor=requirePositiveAmount(l.purchaseToBase??1,"Pack conversion"),price=requireNonNegativeAmount(l.unitCost??0,"Unit cost");
    if(!l.productId||!Number.isFinite(received)||received<0||!Number.isFinite(rejected)||rejected<0||rejected>received||!Number.isFinite(factor)||factor<=0||!Number.isFinite(price)||price<0||received===0) throw new Error("Check each received quantity, rejection, pack conversion and price.");
    return {...l,receivedQty:received,rejectedQty:rejected,acceptedQty:received-rejected,purchaseToBase:factor,unitCost:price,acceptedBaseQty:round((received-rejected)*factor)};
  });
  if (new Set(normalized.map(line => line.productId)).size !== normalized.length) {
    throw new Error("A goods receipt cannot contain duplicate inventory SKUs. Combine quantities into one line per SKU.");
  }
  return runTransaction(db,async tx=>{
    if((await tx.get(receiptRef)).exists()) return {duplicate:true};
    const orderSnap=orderRef?await tx.get(orderRef):null, order=orderSnap?.data()||{};
    const supplierId = resolveEntityId("supplier", { supplierId: order.supplierId || supplier?.id });
    const lockRef = orderRef && supplierId ? supplierCommitmentRef(db, store, supplierId) : null;
    const lockSnap = lockRef ? await tx.get(lockRef) : null;
    if(orderRef&&!orderSnap.exists()) throw new Error("Purchase order not found.");
    if(orderRef&&!RECEIVABLE_PURCHASE_ORDER_STATUSES.includes(order.status)) throw new Error("Only sent or open purchase orders can be received.");
    const refs=normalized.map(l=>doc(db,"stores",store,"inventory",l.productId)), snaps=await Promise.all(refs.map(r=>tx.get(r)));
    if(snaps.some(s=>!s.exists())) throw new Error("An inventory SKU no longer exists.");
    const moves=normalized.map(l=>doc(collection(db,"stores",store,"inventory",l.productId,"movements")));
    const poLines=(order.lines||[]).map(l=>({...l})), receiptLines=[]; let acceptedTotal=0;
    normalized.forEach((l,i)=>{
      const item=snaps[i].data(),before=Number(item.stockOnHand);
      if(!Number.isFinite(before)) throw new Error("Stock balance missing for "+(item.name||l.productName)+". Complete a stocktake first.");
      if(orderRef){
        const po=poLines.find(x=>x.productId===l.productId);
        if(!po) throw new Error("Receipt SKU is not on this purchase order.");
        const outstanding=Number(po.orderedQty)-Number(po.receivedQty||0)-Number(po.rejectedQty||0)-Number(po.cancelledQty||0);
        if(l.receivedQty>outstanding+0.000001) throw new Error("Received quantity exceeds outstanding PO quantity for "+l.productName+".");
        po.receivedQty=round(Number(po.receivedQty||0)+l.acceptedQty);
        po.rejectedQty=round(Number(po.rejectedQty||0)+l.rejectedQty);
      }
      const accepted=l.acceptedBaseQty, newCost=l.unitCost/l.purchaseToBase;
      const oldCost=resolveInventoryUnitCost(item,newCost);
      const stock=before+accepted, wac=stock>0?(before*oldCost+accepted*newCost)/stock:newCost;
      if(accepted>0){
        tx.update(refs[i],{stockOnHand:stock,costPrice:round(wac),unitCost:round(wac),...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:item})});
        tx.set(moves[i],{type:"purchase_receipt",quantityBefore:before,quantityChange:accepted,quantityAfter:stock,baseUnit:item.baseUnit||item.unit||"unit",unitCost:round(newCost),totalCost:round(accepted*newCost),purchaseOrderId:orderId,receiptId,actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
      }
      acceptedTotal+=accepted*newCost;
      if(l.rejectedQty>0){
        const creditRef=doc(db,...root,"credits","records",receiptId+"_"+l.productId);
        tx.set(creditRef,{supplierId,supplierName:order.supplierName||supplier?.name||"",purchaseOrderId:orderId,grnId:receiptId,productId:l.productId,productName:item.name||l.productName,rejectedQty:l.rejectedQty,rejectionReason:l.rejectionReason||"Quality rejection",unitCost:round(newCost),requestedCredit:round(l.rejectedQty*l.purchaseToBase*newCost),status:"pending",...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
      }
      receiptLines.push({...l,productName:item.name||l.productName,baseUnit:item.baseUnit||item.unit||"unit",quantityChange:accepted,quantityBefore:before,quantityAfter:stock,costPerBaseUnit:round(newCost),wacAfter:round(wac)});
    });
    let status=null;
    if(orderRef){
      const version = nextCommitmentVersion(lockSnap);
      tx.set(lockRef, { supplierId, version, updatedBy: actorUid, updatedAt: serverTimestamp() });
      const closed=poLines.every(l=>Number(l.receivedQty||0)+Number(l.rejectedQty||0)+Number(l.cancelledQty||0)>=Number(l.orderedQty));
      const partial=poLines.some(l=>Number(l.receivedQty||0)>0||Number(l.rejectedQty||0)>0);
      status=closed?(poLines.some(l=>Number(l.cancelledQty||0)>0)?"closed":"fully_received"):partial?"partially_received":order.status;
      tx.update(orderRef,{lines:poLines,status,lastGrnId:receiptId,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:order})});
    }
    tx.set(receiptRef,{receiptId,grnNumber:receiptId,purchaseOrderId:orderId,supplierId,supplierName:supplier?.name||order.supplierName||"",direct,lines:receiptLines,acceptedTotal:round(acceptedTotal),invoiceNumber:invoice.number||"",invoiceDate:invoice.date||receivedAt.slice(0,10),invoiceAmount:Number(invoice.amount||acceptedTotal),paymentMode,receivedAt,notes,attachments,receivedBy:actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()}),status:"confirmed"});
    const auditRef=doc(collection(db,"stores",store,"auditLogs"));
    tx.set(auditRef,buildAuditRecord({entityType:"goods_receipt",entityId:receiptId,action:"grn_confirmed",actorUid,oldValue:null,newValue:{purchaseOrderId:orderId,supplierId,acceptedTotal:round(acceptedTotal),direct},details:{purchaseOrderId:orderId,supplierId,acceptedTotal:round(acceptedTotal),direct},sourceModule:"purchasing",createdAt:serverTimestamp()}));
    if(invoice.number&&paymentMode!=="COD"&&paymentMode!=="Petty Cash"){
      const billId=invoice.id||receiptId,billRef=doc(db,...root,"bills","records",billId),days=Number(invoice.termsDays||0),due=new Date((invoice.date||receivedAt.slice(0,10))+"T12:00:00");
      due.setDate(due.getDate()+days);
      tx.set(billRef,{supplierId,supplierName:supplier?.name||order.supplierName||"",purchaseOrderId:orderId,grnId:receiptId,invoiceNumber:invoice.number,invoiceDate:invoice.date||receivedAt.slice(0,10),dueDate:due.toISOString().slice(0,10),amount:Number(invoice.amount||acceptedTotal),matchedAmount:round(acceptedTotal),paidAmount:0,balance:Number(invoice.amount||acceptedTotal),status:"unpaid",...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    }
    return {duplicate:false,acceptedTotal:round(acceptedTotal),status,receiptId};
  });
}

export async function receivePurchaseOrderLine(args){
  return postGoodsReceipt({...args,lines:[{productId:args.productId,receivedQty:args.quantity,unitCost:args.unitCost||0,purchaseToBase:1,productName:args.productName}]});
}

export async function recordSupplierPayment({db,store,billId,amount,paymentId,paymentDate,method,reference,actorUid}){
  assertStoreId(store);
  actorUid=requireActorUid(actorUid);
  billId=requireText(billId,"Supplier bill ID");
  paymentId=requireText(paymentId,"Payment ID");
  const value=requirePositiveAmount(amount,"Supplier payment amount");
  const billRef=doc(db,"stores",store,"purchasing","bills","records",billId),paymentRef=doc(db,"stores",store,"purchasing","payments","records",paymentId);
  return runTransaction(db,async tx=>{
    const [p,b]=await Promise.all([tx.get(paymentRef),tx.get(billRef)]);
    if(p.exists())return {duplicate:true};if(!b.exists())throw new Error("Supplier bill not found.");
    const bill=b.data(),total=Number(bill.amount),paid=Number(bill.paidAmount||0);
    if(BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES.includes(String(bill.status||"").toLowerCase()))throw new Error("A disputed, draft or unapproved bill cannot be paid.");
    if(!Number.isFinite(total)||total<=0||value>total-paid+0.000001)throw new Error("Payment exceeds the bill's outstanding balance.");
    const next=paid+value,nextStatus=next>=total-0.000001?"paid":"partially_paid";
    if(!SUPPLIER_BILL_TRANSITIONS[String(bill.status||"unpaid").toLowerCase()]?.includes(nextStatus)) throw new Error("This supplier bill cannot transition to the requested payment status.");
    tx.update(billRef,{paidAmount:next,balance:Math.max(0,total-next),status:nextStatus,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:bill})});
    tx.set(paymentRef,{billId,supplierId:resolveEntityId("supplier", bill),supplierName:bill.supplierName||"",amount:value,paymentDate:paymentDate||null,method:method||"",reference:reference||"",actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    const auditRef=doc(collection(db,"stores/"+store+"/auditLogs"));
    tx.set(auditRef,buildAuditRecord({entityType:"supplier_bill",entityId:billId,action:"supplier_bill_payment_recorded",actorUid,details:{paymentId,amount:value,method:method||""},sourceModule:"purchasing",createdAt:serverTimestamp()}));
    return {duplicate:false,balance:Math.max(0,total-next)};
  });
}



/**
 * Atomically post a manager-authorized batch of supplier payments from the
 * recorded back-office safe. Bill balances, payment allocations, the safe
 * balance, payment-run record and audit event commit together.
 */
export async function recordSupplierPaymentBatch({
  db,store,payments,runId,method="Cash (Back-office Safe)",
  paymentDate,reference="",actorUid
}) {
  assertStoreId(store);
  actorUid=requireActorUid(actorUid);
  runId=requireText(runId,"Payment run ID");
  if(!Array.isArray(payments)||!payments.length) {
    throw new Error("A signed-in actor, payment run ID and at least one bill are required.");
  }
  if(method!=="Cash (Back-office Safe)") {
    throw new Error("Batch posting is currently limited to the back-office safe because bank and e-wallet balances are not connected.");
  }
  if(payments.length>20) throw new Error("A payment run can contain up to 20 bills.");
  const base="stores/"+store;
  const safeRef=doc(db,base+"/finance/safeBalance");
  const runRef=doc(db,base+"/purchasing/paymentRuns/records/"+runId);
  const entries=payments.map(p=>{
    const billId=requireText(p.billId,"Supplier bill ID"),paymentId=requireText(p.paymentId,"Payment ID");
    const value=requirePositiveAmount(p.amount,"Payment allocation");
    return {...p,amount:round(value),billId,paymentId,billRef:doc(db,base+"/purchasing/bills/records/"+billId),paymentRef:doc(db,base+"/purchasing/payments/records/"+paymentId)};
  });
  if(new Set(entries.map(x=>x.billId)).size!==entries.length||new Set(entries.map(x=>x.paymentId)).size!==entries.length) {
    throw new Error("Duplicate bills or payment IDs are not allowed in one payment run.");
  }
  const total=round(entries.reduce((n,p)=>n+p.amount,0));
  await runTransaction(db,async tx=>{
    const refs=[safeRef,runRef,...entries.flatMap(p=>[p.billRef,p.paymentRef])];
    const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
    const safe=snaps[0];
    if(snaps[1].exists()) throw new Error("This payment run was already posted.");
    const safeAmount=Number(safe.data()?.balance)||0;
    if(total>safeAmount+0.000001) throw new Error("Insufficient back-office safe balance for this payment run.");
    const billSnaps=entries.map((_,i)=>snaps[2+i*2]);
    const paymentSnaps=entries.map((_,i)=>snaps[3+i*2]);
    entries.forEach((p,i)=>{
      if(paymentSnaps[i].exists()) throw new Error("A payment reference already exists; refresh before retrying.");
      if(!billSnaps[i].exists()) throw new Error("A selected supplier bill no longer exists.");
      const bill=billSnaps[i].data(),balance=Number(bill.balance??(Number(bill.amount||0)-Number(bill.paidAmount||0)));
      if(BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES.includes(String(bill.status||"").toLowerCase())) throw new Error("A disputed, draft or unapproved bill cannot be paid.");
      if(!Number.isFinite(balance)||balance<=0||p.amount>balance+0.000001) throw new Error("A payment exceeds the latest outstanding bill balance.");
    });
    entries.forEach((p,i)=>{
      const bill=billSnaps[i].data(),paid=Number(bill.paidAmount||0)+p.amount,balance=round(Math.max(0,Number(bill.amount||0)-paid));
      const currentStatus=String(bill.status||"unpaid").toLowerCase(),nextStatus=balance<=0.009?"paid":"partially_paid";
      if(!SUPPLIER_BILL_TRANSITIONS[currentStatus]?.includes(nextStatus)) throw new Error("A supplier bill cannot transition to the requested payment status.");
      tx.update(p.billRef,{paidAmount:round(paid),balance,status:nextStatus,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:bill})});
      tx.set(p.paymentRef,{billId:p.billId,supplierId:bill.supplierId||null,supplierName:bill.supplierName||"",amount:p.amount,paymentDate:paymentDate||null,method,reference:clean(reference),actorUid,paymentRunId:runId,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    });
    tx.set(safeRef,{balance:round(safeAmount-total),...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:safe.exists()?safe.data():null})},{merge:true});
    tx.set(runRef,{runId,method,paymentDate:paymentDate||null,reference:clean(reference),billIds:entries.map(p=>p.billId),paymentIds:entries.map(p=>p.paymentId),total,status:"posted",actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    const auditRef=doc(collection(db,base+"/auditLogs"));
    tx.set(auditRef,buildAuditRecord({entityType:"supplier_payment_run",entityId:runId,action:"supplier_payment_batch_posted",actorUid,details:{billCount:entries.length,total,method},sourceModule:"purchasing",createdAt:serverTimestamp()}));
  });
  return {runId,total,count:entries.length};
}
