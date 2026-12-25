import React,{useEffect,useMemo,useState} from "react";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { buildAuditRecord } from "../services/auditRecords.js";
import { postSaleToLedger, postSaleRefundTransaction } from "../services/salesLedgerTransactions.js";
import {collection,doc,onSnapshot,runTransaction,serverTimestamp} from "firebase/firestore";
import {Search,Printer,ReceiptText,FileDown,RefreshCw,CalendarDays,ShieldCheck,ChevronDown,ExternalLink,Clock3,Wallet,RotateCcw,FileText} from "lucide-react";
import "./recent-orders-receipts.css";

const STORE = STORE_ID, ROOT = STORE_ROOT,PAGE_SIZE=40;
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const asDate=v=>v?.toDate?.()||(v instanceof Date?v:(typeof v==="string"||typeof v==="number"?new Date(v):null));
const stamp=v=>asDate(v)?.toLocaleString("en-PH",{dateStyle:"medium",timeStyle:"short"})||"—";
const dayKey=v=>{const d=asDate(v);return d&&!Number.isNaN(d.getTime())?d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"):"";};
const tenderName=t=>t?.method||t?.type||t?.provider||t?.paymentMethod||"Payment";
const statusOf=o=>String(o?.status||o?.paymentStatus||"open").toLowerCase().replace(/[ -]/g,"_");
const channelOf=o=>String(o?.serviceType||o?.channel||o?.orderType||"Unspecified");
const orderLabel=o=>o?.receiptNumber||o?.invoiceNumber||o?.orNumber||o?.orderNumber||o?.id||"Unnumbered";
const amountOf=o=>Number(o?.amountDue??o?.total??o?.grandTotal??o?.net_amount??o?.netTotal??0);
const lineItems=o=>Array.isArray(o?.items)?o.items:Array.isArray(o?.lines)?o.lines:[];
const tenderRows=o=>Array.isArray(o?.tenders)?o.tenders:Array.isArray(o?.payments)?o.payments:[];
const settled=o=>["paid","settled"].includes(String(o?.paymentStatus||o?.settlementStatus||"").toLowerCase())||Boolean(o?.ledgerRecordId);
const refundStatusOf=o=>{const r=String(o?.refundStatus||"").toLowerCase();return r&&r!=="none"?r:String(o?.paymentStatus||o?.status||"open").toLowerCase().replace(/[ -]/g,"_");};
const refunded=o=>["refunded","partially_refunded","voided"].includes(refundStatusOf(o))||["cancelled","comp"].includes(statusOf(o));
const paymentStatusLabel=o=>{const p=refundStatusOf(o);if(p==="partially_refunded")return "Partially refunded";if(p==="refunded")return "Refunded";if(p==="voided"||p==="cancelled"||statusOf(o)==="cancelled")return "Voided";if(statusOf(o)==="comp")return "Comp";return settled(o)?"Paid":"Unpaid";};

export default function RecentOrdersReceipts(){
 const [orders,setOrders]=useState([]),[ledger,setLedger]=useState([]),[readings,setReadings]=useState([]),[sessions,setSessions]=useState([]),[member,setMember]=useState(null),[settings,setSettings]=useState({});
 const [query,setQuery]=useState(""),[from,setFrom]=useState(dayKey(new Date())),[to,setTo]=useState(dayKey(new Date()));
 const [channel,setChannel]=useState("All Channels"),[status,setStatus]=useState("All Statuses"),[shift,setShift]=useState("All Shifts"),[branch,setBranch]=useState("All Branches");
 const [savedView,setSavedView]=useState("Custom"),[selectedId,setSelectedId]=useState(""),[page,setPage]=useState(1),[selectedRows,setSelectedRows]=useState([]);
 const [events,setEvents]=useState([]),[control,setControl]=useState({reprintCount:0}),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [receiptOpen,setReceiptOpen]=useState(false),[reprintNo,setReprintNo]=useState(0),[paymentOpen,setPaymentOpen]=useState(false),[paymentLines,setPaymentLines]=useState([{type:"cash",amount:"",referenceNumber:"",network:"",last4:"",approvalCode:"",platformOrderId:"",feeAmount:""}]),[selectedShiftId,setSelectedShiftId]=useState(""),[refundOpen,setRefundOpen]=useState(false),[refundMode,setRefundMode]=useState("partial"),[refundAmount,setRefundAmount]=useState(""),[refundReason,setRefundReason]=useState(""),[refundMethod,setRefundMethod]=useState("cash"),[refundReference,setRefundReference]=useState("");
 useEffect(()=>{
  const stops=[];
  const watch=(path,fn,label)=>stops.push(onSnapshot(path,fn,e=>setError(label+": "+e.message)));
  watch(collection(db,...ROOT,"sales"),s=>setOrders(s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(asDate(b.createdAt)?.getTime()||0)-(asDate(a.createdAt)?.getTime()||0))),"Sales access");
  watch(collection(db,...ROOT,"finance","salesLedger","records"),s=>setLedger(s.docs.map(d=>({id:d.id,...d.data()}))),"Sales ledger access");
  watch(collection(db,...ROOT,"finance","cashReadings","records"),s=>setReadings(s.docs.map(d=>({id:d.id,...d.data()}))),"Z-reading access");
  watch(collection(db,...ROOT,"finance","cashSessions","records"),s=>setSessions(s.docs.map(d=>({id:d.id,...d.data()}))),"Cash shift access");
  if(auth.currentUser?.uid)watch(doc(db,...ROOT,"members",auth.currentUser.uid),s=>setMember(s.exists()?{id:s.id,...s.data()}:null),"Staff access");
  watch(doc(db,...ROOT,"finance","accountingSettings"),s=>setSettings(s.exists()?s.data():{}),"Tax settings access");
  return()=>stops.forEach(stop=>stop());
 },[]);
 const hasPaidSale=o=>settled(o)||ledger.some(x=>x.transactionId===o.id||x.sourceSaleId===o.id||x.orderId===o.id)||["paid","partially_refunded","refunded","voided"].includes(String(o?.paymentStatus||"").toLowerCase());
 const isSettled=o=>!refunded(o)&&hasPaidSale(o);
 const myOpenShifts=sessions.filter(s=>s.status==="open"&&s.cashierUid===auth.currentUser?.uid);
 const selectedShift=myOpenShifts.find(s=>s.id===selectedShiftId)||myOpenShifts[0]||null;
 const memberRole=String(member?.role||"").toLowerCase();
 const manager=member?.active===true&&["owner","manager"].includes(memberRole);
 const canSettle=member?.active===true&&(memberRole==="owner"||(member?.permissions?.finance?.write===true&&member?.permissions?.sales?.write===true));
 useEffect(()=>{if(!myOpenShifts.some(s=>s.id===selectedShiftId))setSelectedShiftId(myOpenShifts[0]?.id||"");},[sessions,selectedShiftId]);
 const branches=useMemo(()=>["All Branches",...new Set(orders.map(o=>o.branchName||o.branchId).filter(Boolean))],[orders]);
 const shifts=useMemo(()=>["All Shifts",...new Set([...orders.map(o=>o.shiftId||o.zReadingId),...readings.map(r=>r.shiftId||r.id)].filter(Boolean).map(String))],[orders,readings]);
 const filtered=useMemo(()=>{
  const q=query.trim().toLowerCase();
  return orders.filter(o=>{
   const date=dayKey(o.businessDate||o.createdAt),st=statusOf(o),channelMatch=channel==="All Channels"||channelOf(o).toLowerCase().includes(channel.toLowerCase());
   const statusMatch=status==="All Statuses"||(status==="Paid / Settled"&&isSettled(o))||(status==="Open / Unsettled"&&!isSettled(o)&&!refunded(o))||(status==="Split"&&(st.includes("split")||tenderRows(o).length>1))||(status==="Partially Refunded"&&refundStatusOf(o)==="partially_refunded")||(status==="Refunded"&&refundStatusOf(o)==="refunded")||(status==="Voided"&&["voided","cancelled"].includes(refundStatusOf(o)))||(status==="Comp"&&st==="comp");
   const shiftId=String(o.shiftId||o.zReadingId||"");const shiftMatch=shift==="All Shifts"||shiftId===shift;
   const branchValue=o.branchName||o.branchId||"";const branchMatch=branch==="All Branches"||String(branchValue)===branch;
   const dateMatch=(!from||date>=from)&&(!to||date<=to);
   const tenders=tenderRows(o).map(t=>[t.reference,t.referenceNumber,t.paymentReference,t.last4,t.cardLast4,t.authCode,t.method,t.provider].join(" ")).join(" ");
   const items=lineItems(o).map(i=>[i.name,i.productName,i.sku,i.notes,...(i.modifiers||i.selectedModifiers||[]).map(m=>typeof m==="string"?m:m.name||m.label)].join(" ")).join(" ");
   const hay=[o.id,orderLabel(o),o.orderNumber,o.queueNumber,o.buzzerNumber,o.dailyQueueNumber,o.externalReference,o.externalRef,o.channelReference,o.paymentReference,o.tableNumber,o.tableId,o.checkId,o.customerName,o.guestName,o.guestPhone,o.phone,o.createdByName,o.cashierName,o.serverName,channelOf(o),tenders,items].join(" ").toLowerCase();
   return channelMatch&&statusMatch&&shiftMatch&&branchMatch&&dateMatch&&(!q||hay.includes(q));
  });
 },[orders,ledger,query,from,to,channel,status,shift,branch]);
 const pageRows=filtered.slice(0,page*PAGE_SIZE);
 const selected=filtered.find(o=>o.id===selectedId)||pageRows[0]||null;
 const ticket=selected?ledger.find(x=>x.orderId===selected.id||x.transactionId===selected.id||x.receiptId===selected.id)||null:null;

 const reprintCount=Number(control.reprintCount||0);
 useEffect(()=>{
  if(!selected){setEvents([]);setControl({reprintCount:0});return;}
  const a=onSnapshot(collection(db,...ROOT,"sales",selected.id,"receiptEvents"),s=>setEvents(s.docs.map(d=>({id:d.id,...d.data()})).sort((x,y)=>(asDate(y.createdAt)?.getTime()||0)-(asDate(x.createdAt)?.getTime()||0))),e=>setError("Receipt history: "+e.message));
  const b=onSnapshot(doc(db,...ROOT,"sales",selected.id,"receiptControls","summary"),s=>setControl(s.exists()?s.data():{reprintCount:0}),e=>setError("Receipt controls: "+e.message));
  return()=>{a();b();};
 },[selected?.id]);
 const metrics=useMemo(()=>{
  const gross=filtered.reduce((n,o)=>n+Number(o.gross_amount??o.grossTotal??o.subtotal??o.total??0),0);
  const discounts=filtered.reduce((n,o)=>n+Number(o.discountAmount??o.discount_total??o.discountsTotal??0),0);
  const reversals=filtered.filter(refunded),reversalValue=reversals.reduce((n,o)=>n+Number(o.amountRefunded??o.refundAmount??o.refundedAmount??(refundStatusOf(o)==="voided"?amountOf(o):0)),0);
  const settledValue=filtered.filter(hasPaidSale).reduce((n,o)=>n+Math.max(0,Number(o.netPaid??(amountOf(o)-Number(o.amountRefunded||0)))),0),pending=filtered.filter(o=>!hasPaidSale(o)&&!refunded(o)).reduce((n,o)=>n+amountOf(o),0);
  return {gross,discounts,reversals:reversals.length,reversalValue,settledValue,pending};
 },[filtered,ledger]);
 const clearFilters=()=>{setQuery("");setFrom("");setTo("");setChannel("All Channels");setStatus("All Statuses");setShift("All Shifts");setBranch("All Branches");setSavedView("Custom");setPage(1);};
 const applyView=v=>{setSavedView(v);setPage(1);if(v==="Today's Exceptions"){setFrom(dayKey(new Date()));setTo(dayKey(new Date()));setStatus("Voided");}else if(v==="SC/PWD Receipts"){setFrom("");setTo("");setStatus("All Statuses");setQuery("senior");}else if(v==="Unsettled Tenders"){setFrom("");setTo("");setStatus("Open / Unsettled");setQuery("");}else clearFilters();};
 const exportCsv=()=>{
  const cols=["Timestamp","Shift / Z-Day","Receipt / Invoice","Order ID","Channel","Table / Queue","Items","Cashier / Server","Tender Legs","Amount Due","Amount Tendered","Change","Payment Method Summary","Payment Status","Amount Refunded","Net Paid","Refund Status","Last Refund Method","Last Refund Reason"];
  const rows=filtered.map(o=>{
   const pay=ledger.find(x=>x.transactionId===o.id||x.sourceSaleId===o.id||x.orderId===o.id);
   const legs=tenderRows(o).length?tenderRows(o):(pay?.tenders||[]);
   return [stamp(o.createdAt),o.shiftId||o.zReadingId||"",orderLabel(o),o.id,channelOf(o),o.tableNumber||o.queueNumber||o.buzzerNumber||"",lineItems(o).map(i=>Number(i.quantity||1)+"x "+(i.name||i.productName||"Item")).join("; "),o.cashierName||o.serverName||o.createdByName||o.createdBy||"",legs.map(tenderName).join(" / "),amountOf(o),Number(o.amountTendered??pay?.tenderTotal??0),Number(o.changeGiven??pay?.changeGiven??0),o.paymentMethod||pay?.paymentMethod||legs.map(tenderName).join(" / "),paymentStatusLabel(o),Number(o.amountRefunded||0),Number(o.netPaid??(amountOf(o)-Number(o.amountRefunded||0))),refundStatusOf(o),o.lastRefundMethod||"",o.lastRefundReason||""];
  });
  const csv=[cols,...rows].map(row=>row.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");
  const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="burgr-labb-orders-"+(from||"all")+"-"+(to||"all")+".csv";a.click();URL.revokeObjectURL(url);
 };
 const toggleRow=id=>setSelectedRows(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
 const printReceipt=()=>{if(!selected)return;setReceiptOpen(true);setTimeout(()=>window.print(),180);};
 async function reprint(){
  if(!selected||!auth.currentUser||!manager){setError("Only an active manager, owner or admin can authorize a reprint.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   await runTransaction(db,async tx=>{
    const memberRef=doc(db,...ROOT,"members",auth.currentUser.uid),controlRef=doc(db,...ROOT,"sales",selected.id,"receiptControls","summary");
    const ms=await tx.get(memberRef),cs=await tx.get(controlRef);
    if(!ms.exists()||ms.data().active!==true||!["owner","manager"].includes(String(ms.data().role||"").toLowerCase()))throw new Error("Active manager authorization is required.");
    const next=Number(cs.exists()?cs.data().reprintCount||0:0)+1,eventRef=doc(collection(db,...ROOT,"sales",selected.id,"receiptEvents")),auditRef=doc(collection(db,...ROOT,"auditLogs")),actorUid=auth.currentUser.uid,now=serverTimestamp();
    tx.set(controlRef,{receiptId:selected.id,reprintCount:next,updatedAt:now,updatedBy:actorUid,actorUid});
    tx.set(eventRef,{transactionId:selected.id,type:"receipt_reprint",receiptId:selected.id,reprintCount:next,output:"receipt",actorUid,sourceModule:"sales",schemaVersion:1,createdAt:now});
    tx.set(auditRef,buildAuditRecord({action:"receipt_reprint",action_type:"receipt_reprint",entityType:"receipt",entityId:selected.id,transactionId:selected.id,original_receipt_id:selected.id,receipt_id:selected.id,reprint_count:next,actorUid,approver_manager_id:actorUid,output:"receipt",server_timestamp:now,sourceModule:"sales",details:{receiptId:selected.id,reprintCount:next,output:"receipt"},createdAt:now}));
    setReprintNo(next);
   });
   setNotice("Reprint event recorded in the receipt trail and audit log. Use the browser print dialog.");
   setReceiptOpen(true);setTimeout(()=>window.print(),180);
  }catch(e){setError(e.message||"Reprint could not be authorized.");}finally{setBusy(false);}
 }
 const openPayment=()=>{
  if(!selected||!canSettle||isSettled(selected)||refunded(selected))return;
  setError("");setNotice("");
  const due=amountOf(selected),type=selectedShift?"cash":"gcash";
  setPaymentLines([{type,amount:String(due),referenceNumber:"",network:"",last4:"",approvalCode:"",platformOrderId:"",feeAmount:""}]);
  setPaymentOpen(true);
 };
 const updatePaymentLine=(index,field,value)=>setPaymentLines(prev=>prev.map((line,i)=>i===index?{...line,[field]:value}:line));
 const addPaymentLine=()=>setPaymentLines(prev=>[...prev,{type:selectedShift?"cash":"gcash",amount:"",referenceNumber:"",network:"",last4:"",approvalCode:"",platformOrderId:"",feeAmount:""}]);
 const removePaymentLine=index=>setPaymentLines(prev=>prev.length>1?prev.filter((_,i)=>i!==index):prev);
 const paymentDue=selected?amountOf(selected):0;
 const paymentTendered=paymentLines.reduce((sum,line)=>sum+Number(line.amount||0),0);
 const paymentCash=paymentLines.filter(line=>line.type==="cash").reduce((sum,line)=>sum+Number(line.amount||0),0);
 const paymentChange=Math.max(0,Number((paymentTendered-paymentDue).toFixed(2)));
 const paymentRemaining=Math.max(0,Number((paymentDue-paymentTendered).toFixed(2)));
 const paymentValid=paymentLines.length>0&&paymentLines.every(line=>{
  const amount=Number(line.amount||0);
  if(!Number.isFinite(amount)||amount<=0)return false;
  if(["gcash","maya","qrph"].includes(line.type))return Boolean(String(line.referenceNumber||"").trim());
  if(line.type==="card")return Boolean(line.network&&String(line.last4||"").length===4&&String(line.approvalCode||"").trim());
  if(["grabfood","foodpanda"].includes(line.type))return Boolean(String(line.platformOrderId||"").trim());
  return true;
 })&&paymentTendered+0.01>=paymentDue&&paymentChange<=paymentCash+0.01&&(paymentCash<=0||Boolean(selectedShift));
 async function settlePayment(){
  if(!selected||!auth.currentUser||!canSettle)return;
  if(!paymentValid){setError("Complete the tender details, cover the amount due and use cash for any change.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const tenderLines=paymentLines.map(line=>({
    type:line.type,amount:Number(line.amount),
    referenceNumber:String(line.referenceNumber||"").trim(),
    network:String(line.network||"").trim(),
    last4:String(line.last4||"").trim(),
    approvalCode:String(line.approvalCode||"").trim(),
    platformOrderId:String(line.platformOrderId||"").trim(),
    feeAmount:Number(line.feeAmount||0)
   }));
   const cashAmount=tenderLines.filter(line=>line.type==="cash").reduce((sum,line)=>sum+line.amount,0);
   const result=await postSaleToLedger({
    db,store:STORE,saleId:selected.id,actorUid:auth.currentUser.uid,
    terminalId:selectedShift?.terminalId||selected.terminalId||"default",
    shiftId:cashAmount>0?selectedShift?.id:null,
    tenders:tenderLines,customerId:selected.guestId||null,
    channel:channelOf(selected),
    deliveryFee:Number(selected.deliveryFee||0),
    serviceCharge:Number(selected.serviceCharge||0),
    tips:Number(selected.tips||0),
    businessDate:selected.businessDate||dayKey(selected.createdAt)
   });
   setPaymentOpen(false);setPaymentLines([]);
   setNotice(`Payment posted to Sales and Ledger. Receipt ${result.documentNumber}; change ${money(result.changeGiven)}.`);
  }catch(e){setError("Payment could not be posted: "+(e.message||"Check the tender details and active cash shift."));}
  finally{setBusy(false);}
 }
 const refundRemaining=selected?Math.max(0,Number((amountOf(selected)-Number(selected.amountRefunded||0)).toFixed(2))):0;
 const canRefund=Boolean(selected&&canSettle&&hasPaidSale(selected)&&refundRemaining>0&&!["refunded","voided"].includes(refundStatusOf(selected)));
 const refundAmountValue=refundMode==="partial"?Number(refundAmount||0):refundRemaining;
 const refundValid=Boolean(refundReason.trim())&&refundAmountValue>0&&refundAmountValue<=refundRemaining+0.001
  &&(refundMode!=="void"||Math.abs(refundAmountValue-refundRemaining)<=0.001)
  &&(refundMethod==="cash"?Boolean(selectedShift):Boolean(refundReference.trim()));
 const openRefund=()=>{
  if(!canRefund)return;
  setError("");setNotice("");setRefundMode("partial");setRefundAmount(String(refundRemaining));
  setRefundReason("");setRefundMethod(selectedShift?"cash":"gcash");setRefundReference("");setRefundOpen(true);
 };
 async function submitRefund(){
  if(!selected||!auth.currentUser||!canRefund)return;
  if(!refundValid){setError("Enter a valid refund amount and reason. Cash refunds require an active drawer shift; non-cash refunds require a reference.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const result=await postSaleRefundTransaction({
    db,store:STORE,transactionId:selected.id,type:refundMode==="void"?"void":"refund",
    amount:refundAmountValue,reason:refundReason,actorUid:auth.currentUser.uid,
    refundMethod,referenceNumber:refundReference,
    shiftId:refundMethod==="cash"?selectedShift?.id:null,
    terminalId:selectedShift?.terminalId||selected.terminalId||"default"
   });
   setRefundOpen(false);
   setNotice(`${result.refundStatus.replaceAll("_"," ")} posted. Total refunded ${money(result.amountRefunded)}; net retained ${money(result.netPaid)}.`);
  }catch(e){setError("Refund / void could not be posted: "+(e.message||"Check the remaining balance and drawer shift."));}
  finally{setBusy(false);}
 }
 const items=selected?lineItems(selected):[],tenders=selected?(tenderRows(selected).length?tenderRows(selected):(ticket?.tenders||[])):[];
 const trail=[...(selected?.lifecycleTrail||selected?.events||[]),...events].sort((a,b)=>(asDate(a.timestamp||a.createdAt)?.getTime()||0)-(asDate(b.timestamp||b.createdAt)?.getTime()||0));
 const taxMode=selected?.taxBreakdown?.taxRegime||selected?.taxConfigSnapshot?.taxRegime||settings.taxRegime||selected?.taxMode||selected?.tax?.mode||"Not recorded";
 const taxAmount=Number(selected?.taxBreakdown?.outputVat??selected?.customerTaxAmount??selected?.taxAmount??selected?.tax?.amount??selected?.vatAmount??0);
 const taxLabel=taxMode==="vat_registered"?(selected?.taxBreakdown?.priceTaxInclusive?"VAT included":"VAT added"):"VAT / tax";
 return <section className="ror-command">
  <header className="ror-command-head"><div><span className="ror-kicker">SALES CONTROL / DOCUMENT MANAGEMENT</span><h1>Recent Orders & Receipts</h1><p>Search the transaction ledger, inspect receipt evidence and track controlled copies.</p></div><div className="ror-live"><i/> Live Firestore ledger <small>{filtered.length.toLocaleString()} matching</small></div></header>
  {error&&<div className="ror-alert error">{error}</div>}{notice&&<div className="ror-alert">{notice}</div>}
  <section className="ror-filter-panel">
   <div className="ror-searchline"><Search size={18}/><input value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} placeholder="Search receipt / invoice, order or queue #, customer, phone, GrabFood / Foodpanda ref, payment ref, table or check ID"/><button onClick={clearFilters}>Reset filters</button></div>
   <div className="ror-filter-controls">
    <label><CalendarDays size={14}/> From <input type="date" value={from} onChange={e=>{setFrom(e.target.value);setPage(1);}}/></label>
    <label>To <input type="date" value={to} onChange={e=>{setTo(e.target.value);setPage(1);}}/></label>
    <label>Shift / Z-Day <select value={shift} onChange={e=>setShift(e.target.value)}>{shifts.map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Branch <select value={branch} onChange={e=>setBranch(e.target.value)}>{branches.map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Saved view <select value={savedView} onChange={e=>applyView(e.target.value)}><option>Custom</option><option>Today's Exceptions</option><option>SC/PWD Receipts</option><option>Unsettled Tenders</option></select></label>
    <span className="ror-queue-state"><Printer size={14}/> Reprints logged: {filtered.reduce((n,o)=>n+Number(o.reprintCount||0),0)}</span>
   </div>
   <div className="ror-pills"><div>{["All Channels","Dine-In","Takeout","Pickup","In-House Delivery","GrabFood","Foodpanda"].map(x=><button key={x} className={channel===x?"active":""} onClick={()=>{setChannel(x);setPage(1);}}>{x}</button>)}</div><select value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}>{["All Statuses","Paid / Settled","Open / Unsettled","Split","Partially Refunded","Refunded","Voided","Comp"].map(x=><option key={x}>{x}</option>)}</select></div>
  </section>
  <section className="ror-kpis">
   <article><span>Matching orders / gross</span><strong>{filtered.length.toLocaleString()}</strong><b>{money(metrics.gross)}</b><small>Gross value in current filters</small></article>
   <article><span>Discounts & statutory relief</span><strong>{money(metrics.discounts)}</strong><small>Saved promo / discount fields only</small></article>
   <article><span>Refunds & voids</span><strong>{metrics.reversals} records</strong><b>{money(metrics.reversalValue)}</b><small>Recorded reversal values only</small></article>
   <article><span>Tender & settlement health</span><strong>{money(metrics.settledValue)}</strong><b>{money(metrics.pending)} pending</b><small>Settled vs open / unsettled</small></article>
  </section>
  <div className="ror-workspace">
   <section className="ror-ledger-panel">
    <div className="ror-panel-heading"><div><h2>Orders & receipts ledger</h2><p>Tap a row to lock its receipt in the inspector.</p></div><span>{pageRows.length} / {filtered.length} loaded</span></div>
    <div className="ror-table-wrap"><table className="ror-table"><thead><tr><th><input aria-label="Select visible rows" type="checkbox" checked={pageRows.length>0&&pageRows.every(o=>selectedRows.includes(o.id))} onChange={e=>setSelectedRows(e.target.checked?[...new Set([...selectedRows,...pageRows.map(o=>o.id)])]:selectedRows.filter(id=>!pageRows.some(o=>o.id===id)))}/></th><th>Timestamp / shift</th><th>Receipt / order</th><th>Channel / context</th><th>Items</th><th>Cashier / tender</th><th>Amount due</th><th>Payment</th></tr></thead><tbody>
    {pageRows.map(o=><tr key={o.id} className={selected?.id===o.id?"selected":""} onClick={()=>setSelectedId(o.id)} onDoubleClick={()=>{setSelectedId(o.id);setReceiptOpen(true);}}><td onClick={e=>e.stopPropagation()}><input type="checkbox" checked={selectedRows.includes(o.id)} onChange={()=>toggleRow(o.id)}/></td><td><b>{stamp(o.createdAt)}</b><small>{o.shiftId||o.zReadingId||"No shift ID"}</small></td><td><b>{orderLabel(o)}</b><small>{o.id}</small></td><td><b>{channelOf(o)}</b><small>{o.tableNumber?"Table "+o.tableNumber:o.queueNumber?"Queue "+o.queueNumber:o.externalReference||"—"}</small></td><td><b>{lineItems(o).reduce((n,i)=>n+Number(i.quantity||1),0)} items</b><small>{lineItems(o).slice(0,2).map(i=>i.name||i.productName||"Item").join(", ")||"No item detail"}</small></td><td><b>{o.cashierName||o.serverName||o.createdByName||o.createdBy||"—"}</b><small>{(tenderRows(o).length?tenderRows(o):(ledger.find(x=>x.transactionId===o.id||x.sourceSaleId===o.id)?.tenders||[])).map(tenderName).join(" / ")||o.paymentMethod||"Tender not saved"}</small></td><td><b>{money(amountOf(o))}</b></td><td><span className={"ror-status "+(isSettled(o)?"settled":refunded(o)?"reversed":"pending")}>{paymentStatusLabel(o)}</span><small>Order: {o.status||"Open"}</small></td></tr>)}
    {!pageRows.length&&<tr><td colSpan="8" className="ror-empty">No saved orders match the selected filters.</td></tr>}
    </tbody></table></div>
    <div className="ror-ledger-foot"><span>{selectedRows.length} selected</span><button onClick={exportCsv}><FileDown size={15}/> Export filtered CSV</button><button disabled={!selectedRows.length} onClick={()=>{const rows=filtered.filter(o=>selectedRows.includes(o.id));const csv=[["Receipt","Order ID","Timestamp","Amount Due","Amount Tendered","Change","Payment Method","Payment Status"],...rows.map(o=>[orderLabel(o),o.id,stamp(o.createdAt),amountOf(o),o.amountTendered||0,o.changeGiven||0,o.paymentMethod||"",paymentStatusLabel(o)])].map(r=>r.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="burgr-labb-selected-orders.csv";a.click();URL.revokeObjectURL(url);}}><FileDown size={15}/> Export selected</button><button onClick={()=>window.print()}><Printer size={15}/> Print ledger</button></div>
    {pageRows.length<filtered.length&&<button className="ror-load-more" onClick={()=>setPage(p=>p+1)}>Load more records</button>}
   </section>
   <aside className="ror-inspector">
    {!selected?<div className="ror-inspector-empty"><ReceiptText size={30}/><b>Select a transaction</b><span>Receipt and audit details will appear here.</span></div>:<>
     <div className="ror-inspector-head"><div><span className="ror-kicker">RECEIPT INSPECTOR</span><h2>{orderLabel(selected)}</h2><small>{stamp(selected.createdAt)} · {channelOf(selected)}</small></div><span className={"ror-status "+(isSettled(selected)?"settled":refunded(selected)?"reversed":"pending")}>{paymentStatusLabel(selected)}</span><small>Order status: {selected.status||"Open"}</small></div>
     <div className="ror-business-head"><b>{selected.businessName||settings.businessName||"BURGR LABB"}</b><small>{selected.branchName||selected.branchId||"Branch not recorded"}</small><strong>{selected.invoiceNumber||selected.receiptNumber||selected.orNumber||"No invoice / OR number saved"}</strong><small>Tax mode: {taxMode} · Issued {stamp(selected.issuedAt||selected.createdAt)}</small><small>Cashier: {selected.cashierName||selected.serverName||selected.createdByName||selected.createdBy||"Not recorded"}</small><small>{channelOf(selected)} · {selected.tableNumber?"Table "+selected.tableNumber:selected.queueNumber?"Queue "+selected.queueNumber:"No table / queue reference"}</small></div>
     {Number(selected.amountRefunded||0)>0&&<section className="ror-refund-summary"><h3>Refund & void summary</h3><div><span>Total refunded</span><b>{money(selected.amountRefunded)}</b></div><div><span>Net retained</span><b>{money(selected.netPaid??(amountOf(selected)-Number(selected.amountRefunded||0)))}</b></div><small>Last: {selected.lastRefundMethod||"—"} · {selected.lastRefundReason||"No reason recorded"} · {selected.lastRefundReference||"No external reference"}</small></section>}
     <div className="ror-inspector-actions">{canRefund&&<button className="ror-refund-btn" disabled={busy} onClick={openRefund}><RotateCcw size={15}/> Refund / Void</button>}{canSettle&&!isSettled(selected)&&!refunded(selected)&&<button className="ror-settle-btn" disabled={busy} onClick={openPayment}><Wallet size={15}/> Settle payment</button>}<button onClick={printReceipt}><ReceiptText size={15}/> Preview / print</button><button disabled={!manager||busy} onClick={reprint}><Printer size={15}/> {busy?"Authorizing…":"Reprint copy"}</button></div>
     {!manager&&<p className="ror-small-note"><ShieldCheck size={13}/> Reprints require an active manager / owner / admin account. Duplicate print is recorded in the audit trail.</p>}
     <div className="ror-receipt-lines"><h3>Itemized sale</h3>{items.length?items.map((it,i)=><div className="ror-receipt-line" key={it.id||i}><div><b>{Number(it.quantity||1)}× {it.name||it.productName||"Item"}</b><small>{(it.modifiers||it.selectedModifiers||[]).map(m=>typeof m==="string"?m:m.name||m.label).join(", ")||it.notes||""}</small>{Number(it.discount_amount??it.discount??0)>0? <small>Discount: {money(it.discount_amount??it.discount)}</small>:null}</div><strong>{money(Number(it.lineTotal??(Number(it.price||0)*Number(it.quantity||1))))}</strong></div>):<p className="ror-small-note">No item lines were saved on this order.</p>}</div>
     <div className="ror-receipt-totals">{[["Gross subtotal",selected.gross_amount??selected.subtotal??selected.total],["Promos / discounts",selected.discountAmount??selected.discount_total??0],["Senior / PWD relief",selected.seniorDiscount??selected.pwdDiscount??selected.statutoryDiscount??0],[taxLabel,taxAmount],["Service charge",selected.serviceCharge??selected.service_charge??0],["Total due",amountOf(selected)]].map(([label,value],i)=><div className={i===5?"total":""} key={label}><span>{label}</span><b>{money(value)}</b></div>)}</div>
     <h3 className="ror-subhead">Tender & settlement log</h3>{tenders.length?tenders.map((t,i)=><div className="ror-tender" key={i}><div><b>{tenderName(t)}</b><small>{t.reference||t.referenceNumber||t.paymentReference||t.last4||"No reference saved"} · {t.status||t.verificationStatus||"Status not saved"}</small></div><strong>{money(t.amount)}</strong></div>):<p className="ror-small-note">No split tender legs are saved on this order.</p>}
     <div className="ror-tender-foot"><span>Amount tendered</span><b>{money(selected.amountTendered??tenders.reduce((n,t)=>n+Number(t.amount||0),0))}</b><span>Change</span><b>{money(selected.changeGiven??selected.change??0)}</b></div>
     <h3 className="ror-subhead">Linked exceptions & audit trail</h3>{trail.length?trail.map((e,i)=><div className="ror-event" key={e.id||i}><i/><div><b>{e.type||e.action_type||e.action||"Transaction event"}</b><small>{stamp(e.timestamp||e.createdAt)} · {e.reason||e.note||e.actorName||e.actorUid||"No note"}</small></div></div>):<p className="ror-small-note">No linked lifecycle or receipt events are recorded for this order.</p>}
     <div className="ror-locked-actions"><b>Controlled adjustments</b><p>Refund, post-sale void, comp and tax correction remain locked until a server-enforced approval and append-only reversal workflow is connected. The original sale is never edited here.</p><button disabled title="Approval workflow not yet connected"><RotateCcw size={14}/> Refund / void / adjust</button></div>
    </>}
   </aside>
  </div>
  <footer className="ror-bottom-dock"><div><b>{filtered.length.toLocaleString()} rows</b><small>Current filtered ledger</small></div><div><button onClick={()=>{const params=new URLSearchParams(window.location.search);params.set("section","finance");params.set("module","Transactions & Sales Ledger");window.history.pushState({},"",window.location.pathname+"?"+params.toString());window.dispatchEvent(new PopStateEvent("popstate"));}}><ExternalLink size={14}/> Sales ledger</button><button onClick={()=>{const params=new URLSearchParams(window.location.search);params.set("section","finance");params.set("module","Cash Management");window.history.pushState({},"",window.location.pathname+"?"+params.toString());window.dispatchEvent(new PopStateEvent("popstate"));}}><Clock3 size={14}/> Z-reading / shifts</button></div><div><span><i/> Live sync</span><button onClick={()=>{setPage(1);setNotice("The ledger is live; Firestore listeners are already active.");}}><RefreshCw size={14}/> Sync status</button></div></footer>
  {paymentOpen&&selected&&<div className="ror-modal-backdrop" role="dialog" aria-modal="true" aria-label="Settle order payment">
   <div className="ror-payment-modal">
    <header className="ror-payment-header"><div><span>PAYMENT SETTLEMENT</span><h2>{orderLabel(selected)}</h2><small>{channelOf(selected)} · {selected.customerName||selected.guestName||"Walk-in"}</small></div><button type="button" onClick={()=>setPaymentOpen(false)}>Close</button></header>
    <div className="ror-payment-due"><span>Amount due</span><strong>{money(paymentDue)}</strong></div>
    {myOpenShifts.length>1&&<label className="ror-payment-shift">Cash drawer shift<select value={selectedShiftId} onChange={e=>setSelectedShiftId(e.target.value)}>{myOpenShifts.map(s=><option key={s.id} value={s.id}>{s.drawerName} · {s.terminalId}</option>)}</select></label>}
    {myOpenShifts.length===1&&<p className="ror-payment-shift-note">Active cash shift: {selectedShift.drawerName} · {selectedShift.terminalId}</p>}
    {!myOpenShifts.length&&<p className="ror-payment-shift-note">No active cash shift. Non-cash tenders only; open a drawer shift to accept cash.</p>}
    <div className="ror-payment-lines">{paymentLines.map((line,index)=><div className="ror-payment-line" key={index}>
     <div className="ror-payment-line-head"><b>Tender {index+1}</b>{paymentLines.length>1&&<button type="button" onClick={()=>removePaymentLine(index)}>Remove</button>}</div>
     <div className="ror-payment-grid">
      <label>Payment method<select value={line.type} onChange={e=>updatePaymentLine(index,"type",e.target.value)}><option value="cash" disabled={!selectedShift}>Cash</option><option value="gcash">GCash</option><option value="maya">Maya</option><option value="qrph">QR Ph</option><option value="card">Card</option><option value="grabfood">GrabFood</option><option value="foodpanda">Foodpanda</option></select></label>
      <label>Amount<input type="number" min="0.01" step="0.01" value={line.amount} onChange={e=>updatePaymentLine(index,"amount",e.target.value)} placeholder="0.00"/></label>
     </div>
     {["gcash","maya","qrph"].includes(line.type)&&<label>Reference number<input value={line.referenceNumber} onChange={e=>updatePaymentLine(index,"referenceNumber",e.target.value)} placeholder="Transaction reference"/></label>}
     {line.type==="card"&&<div className="ror-payment-grid"><label>Card network<select value={line.network} onChange={e=>updatePaymentLine(index,"network",e.target.value)}><option value="">Select network</option><option value="visa">Visa</option><option value="mastercard">Mastercard</option><option value="jcb">JCB</option><option value="amex">American Express</option></select></label><label>Last 4 digits<input maxLength={4} value={line.last4} onChange={e=>updatePaymentLine(index,"last4",e.target.value.replace(/\D/g,""))} placeholder="1234"/></label><label>Approval code<input value={line.approvalCode} onChange={e=>updatePaymentLine(index,"approvalCode",e.target.value)} placeholder="Authorization code"/></label></div>}
     {["grabfood","foodpanda"].includes(line.type)&&<label>Platform order ID<input value={line.platformOrderId} onChange={e=>updatePaymentLine(index,"platformOrderId",e.target.value)} placeholder="Platform order reference"/></label>}
     <label>Merchant / platform fee (optional)<input type="number" min="0" step="0.01" value={line.feeAmount} onChange={e=>updatePaymentLine(index,"feeAmount",e.target.value)} placeholder="0.00"/></label>
    </div>)}</div>
    <button type="button" className="ror-add-tender" onClick={addPaymentLine}>+ Add split tender</button>
    <div className="ror-payment-summary"><div><span>Total tendered</span><b>{money(paymentTendered)}</b></div><div><span>Remaining</span><b>{money(paymentRemaining)}</b></div><div><span>Change due</span><b>{money(paymentChange)}</b></div></div>
    <footer className="ror-payment-footer"><button type="button" onClick={()=>setPaymentOpen(false)}>Cancel</button><button type="button" className="ror-settle-btn" disabled={busy||!paymentValid} onClick={settlePayment}>{busy?"Posting…":"Post payment & update Sales"}</button></footer>
   </div>
  </div>}
  {refundOpen&&selected&&<div className="ror-modal-backdrop" role="dialog" aria-modal="true" aria-label="Refund or void sale">
   <div className="ror-payment-modal ror-refund-modal">
    <header className="ror-payment-header"><div><span>SALES REVERSAL</span><h2>Refund / Void · {orderLabel(selected)}</h2><small>Original amount due {money(amountOf(selected))}</small></div><button type="button" onClick={()=>setRefundOpen(false)}>Close</button></header>
    <div className="ror-payment-due"><span>Remaining refundable balance</span><strong>{money(refundRemaining)}</strong></div>
    <label className="ror-refund-field">Reversal type<select value={refundMode} onChange={e=>setRefundMode(e.target.value)}><option value="partial">Partial refund</option><option value="full">Full refund</option><option value="void">Void entire remaining sale</option></select></label>
    <label className="ror-refund-field">Refund amount<input type="number" min="0.01" max={refundRemaining} step="0.01" value={refundMode==="partial"?refundAmount:refundRemaining} disabled={refundMode!=="partial"} onChange={e=>setRefundAmount(e.target.value)} /></label>
    <label className="ror-refund-field">Refund method<select value={refundMethod} onChange={e=>setRefundMethod(e.target.value)}><option value="cash" disabled={!selectedShift}>Cash</option><option value="card">Card reversal</option><option value="gcash">GCash</option><option value="maya">Maya</option><option value="qrph">QR Ph</option><option value="grabfood">GrabFood</option><option value="foodpanda">Foodpanda</option></select></label>
    {refundMethod==="cash"&&<>{myOpenShifts.length>1&&<label className="ror-refund-field">Cash drawer shift<select value={selectedShiftId} onChange={e=>setSelectedShiftId(e.target.value)}>{myOpenShifts.map(s=><option key={s.id} value={s.id}>{s.drawerName} · {s.terminalId}</option>)}</select></label>}{myOpenShifts.length===1&&<p className="ror-payment-shift-note">Active cash shift: {selectedShift.drawerName} · {selectedShift.terminalId}</p>}{!myOpenShifts.length&&<p className="ror-payment-shift-note">No active cash shift. Select a non-cash refund method or open a drawer shift.</p>}</>}
    {refundMethod!=="cash"&&<label className="ror-refund-field">Refund reference / authorization<input value={refundReference} onChange={e=>setRefundReference(e.target.value)} placeholder="Provider refund reference"/></label>}
    <label className="ror-refund-field">Reason for refund / void<textarea rows="3" value={refundReason} onChange={e=>setRefundReason(e.target.value)} placeholder="Required reason for the financial reversal"/></label>
    <p className="ror-refund-note">The original sale and payment ledger remain unchanged. This action appends a linked financial adjustment and updates the Sales refund balance. Cash refunds also update the active drawer shift.</p>
    <footer className="ror-payment-footer"><button type="button" onClick={()=>setRefundOpen(false)}>Cancel</button><button type="button" className="ror-refund-btn" disabled={busy||!refundValid} onClick={submitRefund}>{busy?"Posting…":refundMode==="void"?"Post void reversal":"Post refund"}</button></footer>
   </div>
  </div>}
  {receiptOpen&&selected&&<div className="ror-print-layer"><div className="ror-print-toolbar"><button onClick={()=>setReceiptOpen(false)}>Close</button><button onClick={()=>window.print()}><Printer size={15}/> Print receipt</button></div><article className="ror-paper"><h2>{selected.businessName||settings.businessName||"BURGR LABB"}</h2><small>{selected.branchName||selected.branchId||""}</small><hr/><b>{selected.invoiceNumber||selected.receiptNumber||selected.orNumber||orderLabel(selected)}</b><small>{stamp(selected.issuedAt||selected.createdAt)}</small><small>{channelOf(selected)} · {selected.customerName||selected.guestName||"Walk-in"}</small><hr/>{items.map((it,i)=><div className="ror-paper-line" key={i}><span>{Number(it.quantity||1)}× {it.name||it.productName||"Item"}</span><b>{money(Number(it.lineTotal??Number(it.price||0)*Number(it.quantity||1)))}</b><small>{(it.modifiers||[]).map(m=>typeof m==="string"?m:m.name).join(", ")}</small></div>)}<hr/><div className="ror-paper-line"><b>TOTAL DUE</b><b>{money(amountOf(selected))}</b></div><small>Tax mode: {taxMode}</small><small>Payment status: {paymentStatusLabel(selected)}</small><small>Refunded: {money(selected.amountRefunded||0)} · Net retained: {money(selected.netPaid??(amountOf(selected)-Number(selected.amountRefunded||0)))}</small>{selected.lastRefundReason&&<small>Last refund: {selected.lastRefundMethod||"—"} · {selected.lastRefundReason} · {selected.lastRefundReference||"No reference"}</small>}{tenders.map((t,i)=><small key={i}>{tenderName(t)} · {money(t.amount)}{t.referenceNumber?" · Ref "+t.referenceNumber:""}</small>)}<small>Amount tendered: {money(selected.amountTendered??ticket?.tenderTotal??0)} · Change: {money(selected.changeGiven??ticket?.changeGiven??0)}</small>{reprintNo>0&&<b className="ror-watermark">*** REPRINT #{reprintNo} ***</b>}<small>Thank you.</small></article></div>}
 </section>;
}
