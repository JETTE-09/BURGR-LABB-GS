import {
  collection, doc, getDocs, runTransaction, serverTimestamp
} from "firebase/firestore";
import { resolveBranchIdentity } from "../config/branch.js";
import { CASH_SHIFT_TRANSITIONS } from "../config/transactionLifecycle.js";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";

const round = value => Number(Number(value || 0).toFixed(2));
const clean = value => String(value || "").trim();
const countsTotal = counts => Object.entries(counts || {}).reduce((sum,[denom,qty]) => {
  const d=Number(denom), q=Number(qty);
  if (!Number.isFinite(d) || d <= 0 || !Number.isInteger(q) || q < 0) {
    throw new Error("Cash denomination counts must be non-negative whole numbers.");
  }
  return sum+d*q;
},0);

export function normalizeDrawerName(name) {
  return clean(name).replace(/\s+/g," ").toLowerCase();
}
function drawerKey(name) {
  const normalized=normalizeDrawerName(name);
  if(!normalized) throw new Error("Enter a drawer name.");
  let hash=2166136261;
  for(let i=0;i<normalized.length;i++) hash=Math.imul(hash^normalized.charCodeAt(i),16777619)>>>0;
  const slug=normalized.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,36)||"drawer";
  return `${slug}-${hash.toString(36)}`;
}
function refs(db,store) {
  assertStoreId(store);
  const root=`stores/${store}/finance`;
  return {
    sessions:collection(db,`${root}/cashSessions/records`),
    movements:collection(db,`${root}/cashMovements/records`),
    readings:collection(db,`${root}/cashReadings/records`),
    locks:collection(db,`${root}/cashDrawerLocks/records`),
    audit:collection(db,`stores/${store}/auditLogs`),
    safe:doc(db,`${root}/safeBalance`),
    counter:doc(db,`${root}/zCounters`)
  };
}
function assertActor(actorUid) { if(!clean(actorUid)) throw new Error("A signed-in employee is required."); }
function assertMoney(value,label="Amount") {
  const n=Number(value);
  if(!Number.isFinite(n)||n<0) throw new Error(`${label} must be zero or greater.`);
  return round(n);
}
function audit(tx,db,store,{action,entityType,entityId,actorUid,terminalId,shiftId,managerApprovalId=null,details={}}) {
  assertStoreId(store);
  const ref=doc(collection(db,`stores/${store}/auditLogs`));
  tx.set(ref,buildAuditRecord({action,entityType,entityId,actorUid,terminalId:terminalId||null,shiftId:shiftId||null,managerApprovalId,details,sourceModule:"finance",createdAt:serverTimestamp()}));
}
function sessionPath(db,store,id){assertStoreId(store);return doc(db,`stores/${store}/finance/cashSessions/records/${id}`);}
function movementPath(db,store,id){assertStoreId(store);return doc(db,`stores/${store}/finance/cashMovements/records/${id}`);}

/** Open a cashier shift on a terminal. The terminal lock enforces one drawer owner. */
export async function openCashDrawerTransaction({
  db,store,drawerName,cashierName,openingCounts,openingFloat,actorUid,
  terminalId="default",managerApprovalId=null,previousLeftInDrawer=null,
  businessDate=new Date().toISOString().slice(0,10),branchName="Main",branchId=null
}) {
  assertActor(actorUid);
  const name=clean(drawerName).replace(/\s+/g," ");
  const cashier=clean(cashierName);
  if(!name||!cashier||!clean(terminalId)) throw new Error("Drawer, cashier and terminal are required.");
  const total=assertMoney(openingFloat??countsTotal(openingCounts),"Opening float");
  if(openingCounts && Math.abs(countsTotal(openingCounts)-total)>0.01) throw new Error("Opening denomination count does not match the opening float.");
  if(previousLeftInDrawer!==null && Math.abs(total-assertMoney(previousLeftInDrawer,"Previous drawer balance"))>0.01 && !managerApprovalId) {
    throw new Error("Manager approval is required when the opening float differs from the previous shift's left-in-drawer amount.");
  }
  const branch = resolveBranchIdentity({ branchId, branchName });
  const key=drawerKey(terminalId), base=`stores/${store}/finance`;
  const lockRef=doc(db,`${base}/cashDrawerLocks/records/${key}`);
  const zLockRef=doc(db,`${base}/zLocks/records/${businessDate}`);
  const dateStateRef=doc(db,`${base}/businessDates/records/${businessDate}`);
  const sessionRef=doc(collection(db,`${base}/cashSessions/records`));
  await runTransaction(db,async tx=>{
    const [lock,zLock,dateState]=await Promise.all([tx.get(lockRef),tx.get(zLockRef),tx.get(dateStateRef)]);
    if(zLock.exists()) throw new Error("This business date is already Z-closed.");
    if(lock.exists()&&lock.data().active===true) throw new Error("This terminal already has an active cashier shift.");
    tx.set(sessionRef,{
      drawerName:name,cashierName:cashier,cashierUid:actorUid,terminalId,
      openingCounts:openingCounts||{},openingFloat:total,leftInDrawer:total,
      cashSales:0,cashRefunds:0,payIns:0,cashDrops:0,payouts:0,
      businessDate,branchId:branch?.branchId||null,branchName:branch?.branchName||null,status:"open",startedAt:serverTimestamp(),startedBy:actorUid,
      managerApprovalId:managerApprovalId||null,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),branchId:branch?.branchId,branchName:branch?.branchName})
    });
    tx.set(lockRef,{active:true,sessionId:sessionRef.id,terminalId,drawerName:name,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:lock.exists()?lock.data():null})});
    tx.set(dateStateRef,{activeShiftCount:(Number(dateState.data()?.activeShiftCount)||0)+1,businessDate,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:dateState.exists()?dateState.data():null})},{merge:true});
    audit(tx,db,store,{action:"cash_shift_opened",entityType:"cash_shift",entityId:sessionRef.id,actorUid,terminalId,shiftId:sessionRef.id,managerApprovalId,details:{openingFloat:total,businessDate,branchId:branch?.branchId||null,branchName:branch?.branchName||null}});
  });
  return sessionRef.id;
}

/** Compatibility alias used by the existing Finance screen. */
export async function closeCashDrawerTransaction({db,store,sessionId,drawerName,closingCounts,closingFloat,actorUid,terminalId="default"}) {
  return closeCashShiftTransaction({db,store,sessionId,closingCounts,actualCash:closingFloat,actorUid,terminalId});
}

export async function recordCashMovement({
  db,store,shiftId,type,amount,reason,category="",accountCode=null,
  actorUid,terminalId="default",managerApprovalId=null,receiptUrl=null,
  reference="",businessDate=null
}) {
  assertActor(actorUid);
  const allowed=["pay_in","safe_drop","payout","cash_refund","no_sale"];
  if(!allowed.includes(type)) throw new Error("Unsupported cash movement type.");
  const value=assertMoney(amount);
  if(type!=="no_sale"&&value<=0) throw new Error("Enter an amount greater than zero.");
  if(!clean(reason)) throw new Error("A reason is required for every drawer movement.");
  if(type==="payout"&&!clean(category)) throw new Error("A payout category is required.");
  const r=refs(db,store), movementRef=doc(r.movements);
  await runTransaction(db,async tx=>{
    const sessionRef=sessionPath(db,store,shiftId),snap=await tx.get(sessionRef);
    if(!snap.exists()||snap.data().status!=="open") throw new Error("Cash movement requires an open shift.");
    const s=snap.data();
    if(s.terminalId!==terminalId) throw new Error("This shift belongs to another terminal.");
    if(type==="payout"&&value>=500&&!managerApprovalId) throw new Error("Manager approval is required for payouts of ₱500 or more.");
    if(type==="payout"&&!receiptUrl) throw new Error("Upload the payout receipt before recording this payout.");
    if(type==="no_sale"&&!managerApprovalId) throw new Error("Manager approval is required to open the drawer without a sale.");
    const change={pay_in:"payIns",safe_drop:"cashDrops",payout:"payouts",cash_refund:"cashRefunds"}[type];
    if(change) tx.update(sessionRef,{[change]:(Number(s[change])||0)+value,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:s})});
    if(type==="safe_drop") {
      const safe=await tx.get(r.safe);
      const balance=Number(safe.data()?.balance)||0;
      tx.set(r.safe,{balance:round(balance+value),...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:safe.exists()?safe.data():null})},{merge:true});
    }
    tx.set(movementRef,{type,amount:value,reason:clean(reason),category:clean(category),accountCode,receiptUrl,reference:clean(reference),shiftId,terminalId,actorUid,managerApprovalId:managerApprovalId||null,businessDate:businessDate||s.businessDate||null,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    audit(tx,db,store,{action:`cash_${type}`,entityType:"cash_movement",entityId:movementRef.id,actorUid,terminalId,shiftId,managerApprovalId,details:{amount:value,reason:clean(reason),category:clean(category)}});
  });
  return movementRef.id;
}

/** Attach actual POS cash tender/refund totals to the active shift exactly once per order. */
export async function recordCashTender({db,store,shiftId,orderId,cashTendered=0,cashRefund=0,actorUid,terminalId="default"}) {
  assertActor(actorUid);
  if(!clean(orderId)) throw new Error("A POS order ID is required.");
  const sessionRef=sessionPath(db,store,shiftId);
  const tender=assertMoney(cashTendered,"Cash tender"),refund=assertMoney(cashRefund,"Cash refund");
  const id=`tender_${shiftId}_${orderId}`,movementRef=movementPath(db,store,id);
  await runTransaction(db,async tx=>{
    const [session,existing]=await Promise.all([tx.get(sessionRef),tx.get(movementRef)]);
    if(existing.exists()) return;
    if(!session.exists()||session.data().status!=="open") throw new Error("Cash tender requires an open cashier shift.");
    if(session.data().terminalId!==terminalId) throw new Error("POS terminal does not own this shift.");
    tx.update(sessionRef,{cashSales:(Number(session.data().cashSales)||0)+tender,cashRefunds:(Number(session.data().cashRefunds)||0)+refund,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:session.data()})});
    tx.set(movementRef,{type:"pos_tender",orderId,cashTendered:tender,cashRefund:refund,shiftId,terminalId,actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    audit(tx,db,store,{action:"pos_cash_tender_recorded",entityType:"cash_tender",entityId:id,actorUid,terminalId,shiftId,details:{orderId,cashTendered:tender,cashRefund:refund}});
  });
  return id;
}

/** X reading is a non-resetting snapshot; it does not close or reset the shift. */
export async function createXReading({db,store,shiftId,actorUid,terminalId="default",totals={},businessDate}) {
  assertActor(actorUid);
  const r=refs(db,store),readingRef=doc(r.readings);
  await runTransaction(db,async tx=>{
    const sessionRef=sessionPath(db,store,shiftId),snap=await tx.get(sessionRef);
    if(!snap.exists()||snap.data().status!=="open") throw new Error("X-Reading requires an open shift.");
    const s=snap.data();
    if(s.terminalId!==terminalId) throw new Error("Shift terminal mismatch.");
    const expected=round((Number(s.openingFloat)||0)+(Number(s.cashSales)||0)+(Number(s.payIns)||0)-(Number(s.cashRefunds)||0)-(Number(s.cashDrops)||0)-(Number(s.payouts)||0));
    tx.set(readingRef,{readingType:"X",shiftId,terminalId,businessDate:businessDate||s.businessDate||null,totals,openingFloat:Number(s.openingFloat)||0,movementTotals:{payIns:Number(s.payIns)||0,cashDrops:Number(s.cashDrops)||0,payouts:Number(s.payouts)||0,cashRefunds:Number(s.cashRefunds)||0},expectedDrawerCash:expected,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    audit(tx,db,store,{action:"x_reading_created",entityType:"cash_reading",entityId:readingRef.id,actorUid,terminalId,shiftId,details:{expectedDrawerCash:expected}});
  });
  return readingRef.id;
}

/** Blind close: actual count is written before expected cash/variance are returned. */
export async function closeCashShiftTransaction({db,store,sessionId,closingCounts={},actualCash,actorUid,terminalId="default",nonCashReconciliation={}}) {
  assertActor(actorUid);
  const actual=assertMoney(actualCash??countsTotal(closingCounts),"Actual cash count");
  if(closingCounts && Object.keys(closingCounts).length>0 && Math.abs(countsTotal(closingCounts)-actual)>0.01) throw new Error("Closing denomination count does not match actual cash.");
  const base=`stores/${store}/finance`,lockRef=doc(db,`${base}/cashDrawerLocks/records/${drawerKey(terminalId)}`);
  let result;
  await runTransaction(db,async tx=>{
    const sessionRef=sessionPath(db,store,sessionId),[snap,lock]=await Promise.all([tx.get(sessionRef),tx.get(lockRef)]);
    if(!snap.exists()||!CASH_SHIFT_TRANSITIONS[snap.data().status]?.includes("closed")) throw new Error("This shift is already closed or does not exist.");
    const s=snap.data();
    if(s.terminalId!==terminalId||!lock.exists()||lock.data().sessionId!==sessionId) throw new Error("Terminal lock mismatch.");
    const expected=round((Number(s.openingFloat)||0)+(Number(s.cashSales)||0)+(Number(s.payIns)||0)-(Number(s.cashRefunds)||0)-(Number(s.cashDrops)||0)-(Number(s.payouts)||0));
    const variance=round(actual-expected);
    const dateStateRef=doc(db,`${base}/businessDates/records/${s.businessDate}`);
    const dateState=await tx.get(dateStateRef);
    tx.update(sessionRef,{closingCounts,actualCash:actual,expectedCash:expected,cashVariance:variance,nonCashReconciliation,status:"closed",closedAt:serverTimestamp(),closedBy:actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:s})});
    tx.set(lockRef,{active:false,sessionId:null,terminalId,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:lock.data()})},{merge:true});
    tx.set(dateStateRef,{activeShiftCount:Math.max(0,(Number(dateState.data()?.activeShiftCount)||0)-1),businessDate:s.businessDate,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:dateState.exists()?dateState.data():null})},{merge:true});
    audit(tx,db,store,{action:"cash_shift_closed",entityType:"cash_shift",entityId:sessionId,actorUid,terminalId,shiftId:sessionId,details:{actualCash:actual,expectedCash:expected,cashVariance:variance}});
    result={actualCash:actual,expectedCash:expected,cashVariance:variance};
  });
  return result;
}

/** Generate a single immutable Z-reading only after all shifts and unpaid checks are resolved. */
export async function createZReading({
  db,store,businessDate,actorUid,totals={},invoiceRange={},retainedFloat=0,
  safeDeposit=0,openUnpaidChecks=0,allowRollover=false,rolloverNote=""
}) {
  assertActor(actorUid);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(clean(businessDate))) throw new Error("Business date must use YYYY-MM-DD.");
  if(Number(openUnpaidChecks)>0&&!allowRollover) throw new Error("Z-Reading is blocked while unpaid checks remain open.");
  if(allowRollover&&!clean(rolloverNote)) throw new Error("A rollover note is required when unpaid checks are carried forward.");
  const r=refs(db,store),zRef=doc(r.readings),lockRef=doc(db,`stores/${store}/finance/zLocks/records/${businessDate}`),dateStateRef=doc(db,`stores/${store}/finance/businessDates/records/${businessDate}`);
  const salesSnapshot=await getDocs(collection(db,`stores/${store}/sales`));
  const openChecks=salesSnapshot.docs.filter(d=>!["completed","cancelled","paid"].includes(String(d.data().status||"").toLowerCase()));
  let zNumber;
  await runTransaction(db,async tx=>{
    const [lock,dateState,counter]=await Promise.all([tx.get(lockRef),tx.get(dateStateRef),tx.get(r.counter)]);
    if(lock.exists()) throw new Error("A Z-Reading has already been issued for this business date.");
    if((Number(dateState.data()?.activeShiftCount)||0)>0) throw new Error("Close every cashier shift before generating the Z-Reading.");
    if(openChecks.length&&!allowRollover) throw new Error("Z-Reading is blocked while open or unpaid POS checks remain.");
    if(openChecks.length&&!clean(rolloverNote)) throw new Error("A rollover note is required for open POS checks.");
    const previous=Number(counter.data()?.lastNumber)||0;
    zNumber=previous+1;
    const retained=assertMoney(retainedFloat,"Retained float"),deposit=assertMoney(safeDeposit,"Safe deposit");
    const netCash=round(Number(totals.cashTendered||0)-Number(totals.cashRefunds||0));
    if(retained+deposit>netCash+0.01) throw new Error("Retained float plus safe deposit cannot exceed net cash tendered.");
    tx.set(zRef,{readingType:"Z",zNumber,zLabel:`Z-${String(zNumber).padStart(4,"0")}`,businessDate,totals,invoiceRange,retainedFloat:retained,safeDeposit:deposit,netCashDeposit:round(netCash-retained),openUnpaidChecks:Math.max(Number(openUnpaidChecks)||0,openChecks.length),rollover:!!allowRollover,rolloverNote:clean(rolloverNote),...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    tx.set(lockRef,{readingId:zRef.id,zNumber,locked:true,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    tx.set(r.counter,{lastNumber:zNumber,...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:counter.exists()?counter.data():null})},{merge:true});
    audit(tx,db,store,{action:"z_reading_issued",entityType:"cash_reading",entityId:zRef.id,actorUid,terminalId:null,shiftId:null,details:{zNumber,businessDate}});
  });
  return {id:zRef.id,zNumber,zLabel:`Z-${String(zNumber).padStart(4,"0")}`};
}

export async function recordSafeDeposit({db,store,amount,depositSlipUrl,bankReference,actorUid}) {
  assertActor(actorUid);
  const value=assertMoney(amount);
  if(value<=0||!clean(depositSlipUrl)) throw new Error("A positive deposit and deposit slip image are required.");
  const r=refs(db,store),depositRef=doc(collection(db,`stores/${store}/finance/safeDeposits/records`));
  await runTransaction(db,async tx=>{
    const safe=await tx.get(r.safe),balance=Number(safe.data()?.balance)||0;
    if(value>balance+0.001) throw new Error("Deposit exceeds the recorded safe balance.");
    tx.set(r.safe,{balance:round(balance-value),...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:safe.exists()?safe.data():null})},{merge:true});
    tx.set(depositRef,{amount:value,depositSlipUrl,bankReference:clean(bankReference),status:"deposited",actorUid,...buildRecordMetadata({actorUid,timestamp:serverTimestamp()})});
    audit(tx,db,store,{action:"safe_to_bank_deposit",entityType:"safe_deposit",entityId:depositRef.id,actorUid,details:{amount:value,bankReference:clean(bankReference)}});
  });
  return depositRef.id;
}

/** Manager approval is a separate immutable audit event; the closed count and variance are never rewritten. */
export async function approveCashVariance({db,store,sessionId,actorUid,explanation}) {
  assertActor(actorUid);
  const note=clean(explanation);
  if(!note) throw new Error("A written variance explanation is required.");
  const sessionRef=sessionPath(db,store,sessionId);
  await runTransaction(db,async tx=>{
    const snap=await tx.get(sessionRef);
    if(!snap.exists()||snap.data().status!=="closed") throw new Error("Only a closed shift can have its variance approved.");
    const s=snap.data();
    if(Math.abs(Number(s.cashVariance)||0)<0.005) throw new Error("This shift has no cash variance to approve.");
    if(s.varianceApproval?.approvedAt) throw new Error("This variance has already been approved.");
    tx.update(sessionRef,{varianceApproval:{approvedBy:actorUid,explanation:note,approvedAt:serverTimestamp()},...buildRecordMetadata({actorUid,timestamp:serverTimestamp(),existing:s})});
    audit(tx,db,store,{action:"cash_variance_approved",entityType:"cash_shift",entityId:sessionId,actorUid,terminalId:s.terminalId,shiftId:sessionId,managerApprovalId:actorUid,details:{cashVariance:Number(s.cashVariance)||0,explanation:note}});
  });
}
