import React,{useEffect,useMemo,useState} from "react";
import {addDoc,collection,doc,onSnapshot,serverTimestamp} from "firebase/firestore";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { buildAuditRecord } from "../services/auditRecords.js";
import { appendLedgerCorrection } from "../services/salesLedgerTransactions.js";
import {Activity,ArrowDownRight,ArrowUpRight,CalendarDays,CheckCircle2,Download,ExternalLink,FileText,Filter,History,Receipt,RefreshCw,Search,ShieldAlert,Wallet,X} from "lucide-react";
import "./transactions-sales-ledger.css";

const STORE = STORE_ID, ROOT = STORE_ROOT,PAGE=35;
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const asDate=v=>v?.toDate?v.toDate():v instanceof Date?v:(typeof v==="string"||typeof v==="number"?new Date(v):null);
const ms=v=>{const d=asDate(v);return d&&!Number.isNaN(d.getTime())?d.getTime():0};
const stamp=v=>ms(v)?asDate(v).toLocaleString("en-PH",{dateStyle:"medium",timeStyle:"short"}):"—";
const day=v=>{const d=asDate(v);return d&&!Number.isNaN(d.getTime())?d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"):String(v||"").slice(0,10)};
const tenderName=t=>({gcash:"GCash",maya:"Maya",qrph:"QR Ph",card:"Card",cash:"Cash",house_account:"House Account",grabfood:"GrabFood",foodpanda:"Foodpanda",bank_transfer:"Bank Transfer"}[String(t?.type||"").toLowerCase()]||t?.type||"Unspecified");
const statusOf=x=>String(x?.clearingStatus||x?.settlementStatus||x?.status||"unclassified").toLowerCase().replace(/[ -]/g,"_");
const channelOf=x=>String(x?.channel||x?.serviceType||"Unspecified");
const taxClass=x=>String(x?.taxBreakdown?.taxStatus||x?.taxBreakdown?.taxType||x?.taxBreakdown?.vatStatus||x?.taxBreakdown?.category||"Not recorded").toLowerCase().replaceAll("_","-");
const refLabel=x=>x?.ledgerDocumentNumber||x?.receiptNumber||x?.invoiceNumber||x?.transactionId||x?.id||"Unnumbered";
const typeLabel=x=>x._kind==="sale"?"Sale":x._kind==="adjustment"?({void:"Void reversal",refund:"Refund",credit_memo:"Credit memo",chargeback:"Chargeback",dispute:"Dispute"}[x.type]||"Adjustment"):x._kind==="house"?"House account":x._kind==="payout"?"Payout batch":"Ledger entry";
const tenderRows=x=>Array.isArray(x?.tenders)?x.tenders:[];
const tenderTotal=(x,types)=>tenderRows(x).filter(t=>!types||types.includes(String(t.type||"").toLowerCase())).reduce((n,t)=>n+Number(t.amount||0),0);
const taxValue=x=>Number(x?.taxBreakdown?.outputVat??x?.taxBreakdown?.vatAmount??x?.taxBreakdown?.taxAmount??x?.outputVat??0);
const ewtValue=x=>Number(x?.taxBreakdown?.ewtAmount??x?.ewtAmount??0);
const eligibleClearing=t=>["pending","unsettled","disputed","in_transit","processing"].includes(statusOf(t));
function Kpi({label,value,detail,icon:Icon}){return <article className="tsl-kpi"><Icon size={15}/><small>{label}</small><strong>{value}</strong><em>{detail}</em></article>}
export default function TransactionsSalesLedgerCommandCenter(){
 const [ledger,setLedger]=useState([]),[adjustments,setAdjustments]=useState([]),[cashReadings,setCashReadings]=useState([]),[houseAccounts,setHouseAccounts]=useState([]),[houseLedger,setHouseLedger]=useState([]),[batches,setBatches]=useState([]),[discrepancies,setDiscrepancies]=useState([]),[audit,setAudit]=useState([]),[member,setMember]=useState(null);
 const [access,setAccess]=useState({ready:false,read:false,write:false,manager:false,audit:false,guests:false}),[loading,setLoading]=useState(true),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[lastSync,setLastSync]=useState(null);
 const [mode,M]=useState("all"),[from,F]=useState(()=>day(new Date())),[to,T]=useState(()=>day(new Date())),[shift,Sh]=useState("all"),[branch,B]=useState("all"),[channel,C]=useState("all"),[tender,H]=useState("all"),[tax,Xtax]=useState("all"),[status,S]=useState("all"),[query,Q]=useState(""),[savedView,V]=useState("Custom"),[page,P]=useState(1),[selectedId,Sel]=useState(""),[inspectorTab,IT]=useState("lines"),[modal,Mo]=useState(""),[note,N]=useState(""),[proof,Proof]=useState(""),[batchProvider,BP]=useState("GrabFood"),[batchRef,BR]=useState(""),[batchGross,BG]=useState(""),[batchFee,BF]=useState(""),[batchNote,BN]=useState(""),[batchIds,BI]=useState([]),[correctionType,CT]=useState("refund"),[correctionAmount,CA]=useState(""),[correctionReason,CR]=useState(""),[correctionReference,CRf]=useState(""),[correctionId,CId]=useState("");
 useEffect(()=>{
  const user=auth.currentUser;if(!user){setAccess({ready:true,read:false,write:false,manager:false,audit:false,guests:false});setLoading(false);setError("Please sign in again.");return;}
  const stops=[];const memberStop=onSnapshot(doc(db,...ROOT,"members",user.uid),snap=>{
   stops.splice(0).forEach(fn=>fn());const m=snap.exists()?snap.data():null;setMember(m);
   const active=m?.active===true,role=String(m?.role||"").toLowerCase(),p=m?.permissions||{},owner=active&&role==="owner",canRead=owner||(active&&p.finance?.read===true),canWrite=owner||(active&&p.finance?.write===true),manager=active&&["owner","manager"].includes(role),auditRead=owner||(active&&p.admin?.auditRead===true),guests=owner||(active&&p.guests?.read===true);
   setAccess({ready:true,read:canRead,write:canWrite,manager,audit:auditRead,guests});
   if(!canRead){setLoading(false);setError("Finance read permission is required to view the ledger.");return;}
   setLoading(true);const watch=(path,setter,label)=>stops.push(onSnapshot(collection(db,...ROOT,...path),snap=>{setter(snap.docs.map(d=>({id:d.id,...d.data()})));setLastSync(new Date());setLoading(false);setError("");},e=>{setLoading(false);setError(label+": "+e.message);}));
   watch(["finance","salesLedger","records"],setLedger,"Sales ledger");
   watch(["finance","salesLedger","adjustments"],setAdjustments,"Ledger corrections");
   watch(["finance","cashReadings","records"],setCashReadings,"Cash readings");
   watch(["finance","salesLedger","payoutBatches"],setBatches,"Payout batches");
   watch(["finance","salesLedger","discrepancies"],setDiscrepancies,"Discrepancy notes");
   if(guests){watch(["guests","houseAccounts","records"],setHouseAccounts,"House accounts");watch(["guests","houseAccounts","ledger"],setHouseLedger,"House account ledger");}else{setHouseAccounts([]);setHouseLedger([]);}
   if(auditRead)watch(["auditLogs"],setAudit,"Audit trail");else setAudit([]);
  },e=>{setAccess(a=>({...a,ready:true,read:false}));setLoading(false);setError("Could not verify Finance access: "+e.message);});
  return()=>{memberStop();stops.forEach(fn=>fn());};
 },[]);
 const branchOptions=useMemo(()=>["all",...new Set(ledger.map(x=>x.branchName||x.branchId).filter(Boolean).map(String))],[ledger]);
 const shiftOptions=useMemo(()=>["all",...new Set(ledger.map(x=>x.shiftId||x.zReadingId).filter(Boolean).map(String))],[ledger]);
 const salesRows=useMemo(()=>ledger.map(x=>({...x,_kind:"sale",_time:x.paidAt||x.createdAt})),[ledger]);
 const correctionRows=useMemo(()=>adjustments.map(x=>({...x,_kind:"adjustment",_time:x.createdAt})),[adjustments]);
 const houseRows=useMemo(()=>houseLedger.map(x=>({...x,_kind:"house",_time:x.createdAt})),[houseLedger]);
 const payoutRows=useMemo(()=>batches.map(x=>({...x,_kind:"payout",_time:x.createdAt})),[batches]);
 const allRows=useMemo(()=>[...salesRows,...correctionRows,...(access.guests?houseRows:[]),...payoutRows].sort((a,b)=>ms(b._time)-ms(a._time)),[salesRows,correctionRows,houseRows,payoutRows,access.guests]);
 const filtered=useMemo(()=>{
  const q=query.trim().toLowerCase();
  return allRows.filter(x=>{
   const d=day(x.businessDate||x._time);if(from&&d<from)return false;if(to&&d>to)return false;
   const shiftId=String(x.shiftId||x.zReadingId||"");if(shift!=="all"&&shiftId!==shift)return false;
   const br=String(x.branchName||x.branchId||"");if(branch!=="all"&&br!==branch)return false;
   const ch=channelOf(x).toLowerCase(),ts=tenderRows(x).map(t=>String(t.type||"").toLowerCase());
   if(channel!=="all"&&!ch.includes(channel))return false;
   if(tender!=="all"&&!ts.includes(tender)&&!(x._kind==="house"&&String(x.method||"").toLowerCase().includes(tender)))return false;
   if(tax!=="all"&&taxClass(x)!==tax)return false;
   const st=statusOf(x);if(status!=="all"&&st!==status)return false;
   if(mode==="sales"&&x._kind!=="sale")return false;
   if(mode==="payments"&&x._kind!=="sale"&&x._kind!=="house")return false;
   if(mode==="reversals"&&!(x._kind==="adjustment"))return false;
   if(mode==="clearing"&&!(x._kind==="payout"||tenderRows(x).some(t=>["grabfood","foodpanda","card","gcash","maya","qrph"].includes(String(t.type||"").toLowerCase()))))return false;
   if(mode==="house"&&x._kind!=="house"&&!(x._kind==="sale"&&x.tenders?.some(t=>t.type==="house_account")))return false;
   const hay=[x.id,refLabel(x),x.transactionId,x.originalDocumentNumber,x.referenceNumber,x.batchReference,x.customerName,x.cashierName,x.cashierId,x.createdBy,x.serverId,x.tableId,x.channel,x.reason,x.method,x.accountName,x.accountId,shiftId,br,...(x.lines||[]).map(l=>l.name),...tenderRows(x).flatMap(t=>[t.type,t.referenceNumber,t.platformOrderId,t.batchCode,t.approvalCode,t.last4])].join(" ").toLowerCase();
   return !q||hay.includes(q);
  });
 },[allRows,from,to,shift,branch,channel,tender,tax,status,mode,query]);
 useEffect(()=>P(1),[mode,from,to,shift,branch,channel,tender,tax,status,query]);
 const selected=filtered.find(x=>x.id===selectedId)||filtered[0]||null;
 useEffect(()=>{if(selected&&!selectedId)Sel(selected.id);if(selectedId&&!filtered.some(x=>x.id===selectedId))Sel(filtered[0]?.id||"");},[selected?.id,selectedId,filtered.length]);
 const metrics=useMemo(()=>{
  const sales=filtered.filter(x=>x._kind==="sale"),gross=sales.reduce((n,x)=>n+Number(x.grossSales||0),0),net=sales.reduce((n,x)=>n+Number(x.netSales||0),0),discounts=sales.reduce((n,x)=>n+Number(x.promoDiscount||0)+Number(x.statutoryDiscount||0),0),reversals=filtered.filter(x=>x._kind==="adjustment"&&["refund","void","credit_memo"].includes(x.type)).reduce((n,x)=>n+Number(x.amount||0),0),collected=sales.reduce((n,x)=>n+Number(x.tenderTotal||0),0)+houseRows.filter(x=>x.type==="payment"&&filtered.some(r=>r.id===x.id)).reduce((n,x)=>n+Number(x.amount||0),0);
  const pending=sales.reduce((n,x)=>n+tenderRows(x).filter(eligibleClearing).reduce((a,t)=>a+Number(t.netExpectedPayout??t.amount??0),0),0);
  const taxKnown=sales.some(x=>taxValue(x)!==0||ewtValue(x)!==0),vat=sales.reduce((n,x)=>n+taxValue(x),0),ewt=sales.reduce((n,x)=>n+ewtValue(x),0);
  return {gross,net:net-reversals,discounts,reversals,collected,pending,vat,ewt,taxKnown,sales:sales.length};
 },[filtered,houseRows]);
 const selectedAudit=selected?audit.filter(a=>a.entityId===selected.id||a.details?.transactionId===selected.id||a.details?.saleId===selected.id).sort((a,b)=>ms(b.createdAt)-ms(a.createdAt)):[];
 const selectedAdjustments=selected?adjustments.filter(a=>a.transactionId===selected.id||a.correctionId===selected.id).sort((a,b)=>ms(b.createdAt)-ms(a.createdAt)):[];
 const selectedTenders=selected?tenderRows(selected):[];
 const rows=filtered.slice((page-1)*PAGE,page*PAGE),pages=Math.max(1,Math.ceil(filtered.length/PAGE));
 const clear=()=>{F("");T("");Sh("all");B("all");C("all");H("all");Xtax("all");S("all");Q("");V("Custom");};
 const applyView=v=>{V(v);if(v==="Unmatched Tenders"){M("clearing");S("pending");}else if(v==="Refunds & Voids"){M("reversals");S("all");}else if(v==="House Accounts"){M("house");S("all");}else if(v==="All Transactions"){M("all");clear();}};
 const exportCsv=()=>{
  const cols=["Posting Timestamp","Business Date","Z-Day / Shift","Transaction ID","Receipt / Invoice","Entry Type","Channel","Tender","Reference","Gross PHP","Net PHP","Clearing Status","Cashier / Approver"];
  const data=filtered.map(x=>[stamp(x._time),day(x.businessDate||x._time),x.shiftId||x.zReadingId||"",x.transactionId||x.id,refLabel(x),typeLabel(x),channelOf(x),tenderRows(x).map(t=>tenderName(t)).join(" / ")||x.method||"",tenderRows(x).map(t=>t.referenceNumber||t.platformOrderId||"").filter(Boolean).join(" / "),x.grossSales??x.amount??"",x.netSales??x.amount??"",statusOf(x),x.cashierName||x.cashierId||x.createdBy||""]);
  const csv=[cols,...data].map(r=>r.map(v=>'"'+String(v??"").replaceAll('"','""')+'"').join(",")).join("\r\n");
  const a=document.createElement("a"),url=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
  a.href=url;a.download="burgr-labb-sales-ledger-"+(from||"all")+"-"+(to||"all")+".csv";a.click();URL.revokeObjectURL(url);
 };
 const goTo=(section,module)=>{window.location.href="?section="+encodeURIComponent(section)+"&module="+encodeURIComponent(module);};
 function openCorrection(type){
   if(!selected||selected._kind!=="sale")return;
   CT(type);CA(type==="void"?Number(selected.netSales||0).toFixed(2):"");CR("");CRf("");CId(crypto.randomUUID());Mo("correction");
  }
  async function saveCorrection(e){
   e.preventDefault();
   if(!selected||selected._kind!=="sale"||!access.write||!access.manager)return setError("Manager/owner Finance write permission is required.");
   if(!correctionReason.trim())return setError("Enter a refund or void reason.");
   setBusy(true);setError("");setNotice("");
   try{
    const id=await appendLedgerCorrection({db,store:STORE,transactionId:selected.transactionId||selected.id,type:correctionType,amount:Number(correctionAmount),reason:correctionReason.trim(),actorUid:auth.currentUser.uid,referenceNumber:correctionReference.trim()||null,correctionId});
    Mo("");setNotice((correctionType==="void"?"Sale voided":"Refund recorded")+" · "+id+". Original ledger transaction remains unchanged.");
   }catch(e){setError(e.message||"The correction could not be recorded.");}
   finally{setBusy(false);}
  }
  async function saveDiscrepancy(e){e.preventDefault();if(!selected||!access.write||!access.manager)return setError("Manager/owner Finance write permission is required.");if(!note.trim())return setError("Enter an investigation note.");setBusy(true);setError("");setNotice("");try{await addDoc(collection(db,...ROOT,"finance","salesLedger","discrepancies"),{transactionId:selected.transactionId||selected.id,documentNumber:refLabel(selected),note:note.trim(),proofReference:proof.trim()||null,status:"open",actorUid:auth.currentUser.uid,createdAt:serverTimestamp()});await addDoc(collection(db,...ROOT,"auditLogs"),buildAuditRecord({action:"sales_ledger_discrepancy_flagged",entityType:"sales_ledger_discrepancy",entityId:selected.id,actorUid:auth.currentUser.uid,details:{note:note.trim(),proofReference:proof.trim()||null},sourceModule:"sales",createdAt:serverTimestamp()}));N("");Proof("");Mo("");setNotice("Discrepancy note appended. The original transaction remains unchanged.");}catch(e){setError(e.message);}finally{setBusy(false);}}
 async function savePayoutBatch(e){e.preventDefault();const gross=Number(batchGross),fee=Number(batchFee||0);if(!access.write||!access.manager)return setError("Manager/owner Finance write permission is required.");if(!batchRef.trim()||!Number.isFinite(gross)||gross<=0||!Number.isFinite(fee)||fee<0||fee>gross||!batchIds.length)return setError("Enter the batch reference, valid gross amount and at least one matched transaction.");const matches=ledger.filter(x=>batchIds.includes(x.id));const expected=matches.reduce((n,x)=>n+tenderRows(x).filter(t=>{const ty=String(t.type||"").toLowerCase();return batchProvider==="GrabFood"?ty==="grabfood":batchProvider==="Foodpanda"?ty==="foodpanda":ty==="card";}).reduce((a,t)=>a+Number(t.amount||0),0),0);if(expected<=0)return setError("Selected transactions contain no matching provider tender.");setBusy(true);setError("");setNotice("");try{await addDoc(collection(db,...ROOT,"finance","salesLedger","payoutBatches"),{provider:batchProvider,batchReference:batchRef.trim(),grossAmount:gross,feeAmount:fee,netAmount:Number((gross-fee).toFixed(2)),matchedTenderAmount:Number(expected.toFixed(2)),variance:Number((gross-expected).toFixed(2)),transactionIds:batchIds,status:"review_pending",note:batchNote.trim()||null,actorUid:auth.currentUser.uid,createdAt:serverTimestamp()});await addDoc(collection(db,...ROOT,"auditLogs"),buildAuditRecord({action:"sales_ledger_payout_batch_recorded",entityType:"sales_ledger_payout_batch",entityId:batchRef.trim(),actorUid:auth.currentUser.uid,details:{provider:batchProvider,grossAmount:gross,feeAmount:fee,matchedTenderAmount:expected,transactionIds:batchIds},sourceModule:"sales",createdAt:serverTimestamp()}));Mo("");BI([]);BR("");BG("");BF("");BN("");setNotice("Payout batch recorded for review. Original tender and sale records were not changed.");}catch(e){setError(e.message);}finally{setBusy(false);}}
 const toggleBatch=id=>BI(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
 const latestZ=[...cashReadings].filter(r=>r.readingType==="Z").sort((a,b)=>ms(b.createdAt)-ms(a.createdAt))[0];
 const zCashKnown=latestZ&&latestZ.totals&&latestZ.totals.cashTendered!==undefined;
 const zLedgerCash=latestZ?ledger.filter(x=>day(x.businessDate||x.paidAt)===latestZ.businessDate).reduce((n,x)=>n+tenderTotal(x,["cash"]),0):0;
 const zReportedCash=latestZ?Number(latestZ.totals?.cashTendered||0)-Number(latestZ.totals?.cashRefunds||0):0;
 const zVariance=latestZ&&zCashKnown?Number((zLedgerCash-zReportedCash).toFixed(2)):null;
 const selectedBatchExpected=ledger.filter(x=>batchIds.includes(x.id)).reduce((n,x)=>n+tenderRows(x).filter(t=>batchProvider==="GrabFood"?t.type==="grabfood":batchProvider==="Foodpanda"?t.type==="foodpanda":t.type==="card").reduce((a,t)=>a+Number(t.amount||0),0),0);
 const selectedDiscrepancies=selected?discrepancies.filter(d=>d.transactionId===(selected.transactionId||selected.id)).sort((a,b)=>ms(b.createdAt)-ms(a.createdAt)):[];
 if(!access.ready)return <section className="tsl-workspace"><p>Checking Finance access…</p></section>;
 if(!access.read)return <section className="tsl-workspace"><div className="tsl-alert error">{error||"Finance access is restricted."}</div></section>;
 return <section className="tsl-workspace">
  <header className="tsl-heading"><div><small>FINANCIAL CONTROL / IMMUTABLE RECORDS</small><h1>Transactions & Sales Ledger</h1><p>Posted sales, tender legs, corrections and settlement evidence.</p></div><span className="tsl-live"><i/> Live ledger {lastSync?stamp(lastSync):"syncing"}</span></header>
  <section className="tsl-filterbar">
   <nav className="tsl-modes">{[["all","All Transactions"],["sales","Sales & Invoices"],["payments","Payments & Tenders"],["reversals","Refunds, Voids & Comps"],["clearing","Aggregator & Payout Clearing"],["house","House Account Settlements"]].map(([id,label])=><button key={id} className={mode===id?"active":""} onClick={()=>M(id)}>{label}</button>)}</nav>
   <div className="tsl-filtergrid">
    <label><CalendarDays size={13}/> From <input type="date" value={from} onChange={e=>F(e.target.value)}/></label><label>To <input type="date" value={to} onChange={e=>T(e.target.value)}/></label>
    <label>Shift / Z-Day <select value={shift} onChange={e=>Sh(e.target.value)}><option value="all">All shifts</option>{shiftOptions.filter(x=>x!=="all").map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Branch <select value={branch} onChange={e=>B(e.target.value)}><option value="all">All branches</option>{branchOptions.filter(x=>x!=="all").map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Channel <select value={channel} onChange={e=>C(e.target.value)}><option value="all">All channels</option>{["dine","takeout","pickup","delivery","grabfood","foodpanda"].map(x=><option key={x} value={x}>{x}</option>)}</select></label>
    <label>Tender <select value={tender} onChange={e=>H(e.target.value)}><option value="all">All tenders</option>{["cash","gcash","maya","card","bank_transfer","house_account","grabfood","foodpanda"].map(x=><option key={x} value={x}>{tenderName({type:x})}</option>)}</select></label>
    <label>Tax class <select value={tax} onChange={e=>Xtax(e.target.value)}><option value="all">All tax tags</option>{["vatable","vat-exempt","non-vat","zero-rated","not recorded"].map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Status <select value={status} onChange={e=>S(e.target.value)}><option value="all">All statuses</option>{["settled","pending","unsettled","disputed","reversed","completed","review_pending","open"].map(x=><option key={x}>{x}</option>)}</select></label>
    <div className="tsl-search"><Search size={14}/><input value={query} onChange={e=>Q(e.target.value)} placeholder="Transaction, receipt, payment ref, customer, cashier…"/>{query&&<button onClick={()=>Q("")}><X size={13}/></button>}</div>
    <label>Saved views <select value={savedView} onChange={e=>applyView(e.target.value)}><option>Custom</option><option>All Transactions</option><option>Unmatched Tenders</option><option>Refunds & Voids</option><option>House Accounts</option></select></label>
    <button className="tsl-utility" onClick={clear}><Filter size={13}/> Reset</button><button className="tsl-primary" onClick={()=>Mo("payout")}><RefreshCw size={13}/> Reconcile payouts</button>
   </div>
  </section>
  {error&&<div className="tsl-alert error">{error}</div>}{notice&&<div className="tsl-alert">{notice}<button onClick={()=>setNotice("")}><X size={13}/></button></div>}{loading&&<p className="tsl-loading">Syncing live records…</p>}
  <section className="tsl-kpis">
   <Kpi icon={ArrowUpRight} label="Gross vs. Net Sales" value={money(metrics.gross)} detail={"Net "+money(metrics.net)+" · Discounts "+money(metrics.discounts)}/>
   <Kpi icon={Wallet} label="Collected / Settled Tenders" value={money(metrics.collected)} detail={metrics.sales+" posted sales records"}/>
   <Kpi icon={Activity} label="Pending Clearing / A/R" value={money(metrics.pending+(access.guests?houseAccounts.reduce((n,a)=>n+Number(a.balance||0),0):0))} detail="Only explicit pending tender flags + house balances"/>
   <Kpi icon={ArrowDownRight} label="Discounts & Reversals" value={money(metrics.discounts+metrics.reversals)} detail={"Reversals "+money(metrics.reversals)}/>
   <Kpi icon={FileText} label="Tax & EWT Snapshot" value={metrics.taxKnown?money(metrics.vat):"Not recorded"} detail={metrics.taxKnown?"EWT "+money(metrics.ewt):"No tax amount stored on filtered entries"}/>
  </section>
  <section className="tsl-main">
   <div className="tsl-ledger">
    <header><div><small>POSTED ENTRIES / APPEND-ONLY VIEW</small><b>{filtered.length.toLocaleString()} matching records</b></div><button onClick={exportCsv}><Download size={13}/> Export ledger</button></header>
    <div className="tsl-table-wrap"><table><thead><tr><th>Posting / Z-Day</th><th>Transaction / Document</th><th>Entry / Channel</th><th>Tender / Reference</th><th>Gross / Net</th><th>Clearing</th><th>Cashier</th></tr></thead><tbody>
     {rows.map(x=><tr key={x._kind+":"+x.id} className={selected?.id===x.id&&selected? "selected":""} onClick={()=>Sel(x.id)}><td><b>{stamp(x._time)}</b><small>{x.shiftId||x.zReadingId||"—"}</small></td><td><b>{refLabel(x)}</b><small>{x.transactionId||x.id}</small></td><td><b>{typeLabel(x)}</b><small>{channelOf(x)}</small></td><td><b>{tenderRows(x).map(t=>tenderName(t)).join(" + ")||x.method||"—"}</b><small>{tenderRows(x).map(t=>t.referenceNumber||t.platformOrderId||t.batchCode).filter(Boolean).join(" · ")||x.reference||"—"}</small></td><td><b>{money(x.grossSales??x.amount??0)}</b><small>Net {money(x.netSales??x.amount??0)}</small></td><td><span className={"tsl-status "+statusOf(x)}>{statusOf(x).replaceAll("_"," ")}</span></td><td>{x.cashierName||x.cashierId||x.createdBy||x.actorUid||"—"}</td></tr>)}
     {!rows.length&&<tr><td colSpan="7" className="tsl-empty">No posted records match this filter. Unsettled POS orders are not inserted into the financial ledger.</td></tr>}
    </tbody></table></div>
    <footer><span>{rows.length} of {filtered.length} loaded · {PAGE} per page</span><div><button disabled={page<=1} onClick={()=>P(page-1)}>Previous</button><b>{page} / {pages}</b><button disabled={page>=pages} onClick={()=>P(page+1)}>Next</button></div></footer>
   </div>
   <aside className="tsl-inspector">
    {!selected?<div className="tsl-empty-inspector"><Receipt size={25}/><b>Select a ledger entry</b><span>Transaction details will appear here.</span></div>:<>
     <header><div><small>{typeLabel(selected).toUpperCase()} / {statusOf(selected).replaceAll("_"," ").toUpperCase()}</small><h2>{refLabel(selected)}</h2><p>{selected.transactionId||selected.id} · {stamp(selected._time)}</p></div><span className="tsl-lock">IMMUTABLE</span></header>
     <div className="tsl-inspector-actions"><button onClick={()=>goTo("sales","Recent Orders & Receipts")}><Receipt size={12}/> Source receipt</button><button onClick={()=>openCorrection("refund")} disabled={!access.manager||!access.write||selected._kind!=="sale"||selected.status!=="completed"}>Refund</button><button onClick={()=>openCorrection("void")} disabled={!access.manager||!access.write||selected._kind!=="sale"||selected.status!=="completed"}>Void sale</button><button onClick={()=>Mo("discrepancy")} disabled={!access.manager||selected._kind!=="sale"}><ShieldAlert size={12}/> Flag discrepancy</button></div>
     <nav className="tsl-inspector-tabs">{[["lines","Lines & margin"],["tenders","Tender legs"],["tax","Tax & reversals"],["audit","Audit trail"]].map(([id,label])=><button key={id} className={inspectorTab===id?"active":""} onClick={()=>IT(id)}>{label}</button>)}</nav>
     <div className="tsl-inspector-body">
      {inspectorTab==="lines"&&<><section><h3>Line & margin summary</h3>{(selected.lines||[]).map((l,i)=><article className="tsl-line" key={i}><div><b>{l.quantity||1} × {l.name||l.productName||"Item"}</b><small>{(l.modifiers||[]).map(m=>m.name).filter(Boolean).join(", ")||"No modifier details"}</small></div><strong>{money(l.lineGross??Number(l.quantity||1)*(Number(l.unitPrice||l.price||0)+Number(l.modifierPrice||0)))}</strong></article>)}{!(selected.lines||[]).length&&<p>No item lines are stored on this entry.</p>}</section><div className="tsl-totals"><span>Gross sales <b>{money(selected.grossSales)}</b></span><span>Promo discount <b>−{money(selected.promoDiscount)}</b></span><span>Statutory relief <b>−{money(selected.statutoryDiscount)}</b></span><span>Net sales <b>{money(selected.netSales)}</b></span><span>COGS snapshot <b>{selected.cogsComplete?money(selected.totalCogs):"Incomplete"}</b></span></div></>}
      {inspectorTab==="tenders"&&<><section><h3>Tender & settlement legs</h3>{selectedTenders.map((t,i)=><article className="tsl-line" key={i}><div><b>{tenderName(t)} · {money(t.amount)}</b><small>Ref {t.referenceNumber||t.platformOrderId||t.approvalCode||"Not recorded"} · Batch {t.batchCode||"—"} · {statusOf(t).replaceAll("_"," ")}</small><small>Terminal {t.terminalId||selected.terminalId||"—"} · Shift {selected.shiftId||"—"}</small></div><strong>{money(t.netExpectedPayout??t.amount)}</strong></article>)}{!selectedTenders.length&&<p>No tender legs are stored on this entry.</p>}</section><section><h3>Linked cash shift</h3><p>{selected.shiftId||"No cash shift ID recorded"} · Terminal {selected.terminalId||"—"}</p><p>Cash Management owns drawer movements and Z-reading closure.</p></section></>}
      {inspectorTab==="tax"&&<><section><h3>Tax & statutory relief</h3><pre>{JSON.stringify(selected.taxBreakdown||{status:"No tax breakdown stored"},null,2)}</pre><p>Statutory discount snapshot: {money(selected.statutoryDiscount)}. Identity references: {selected.scPwdReference||selected.customerTaxReference||"Not stored on this transaction."}</p></section><section><h3>Linked reversals & credit memos</h3>{selectedAdjustments.map(a=><article className="tsl-line" key={a.id}><div><b>{a.type} · {a.originalDocumentNumber||a.transactionId}</b><small>{a.reason} · {stamp(a.createdAt)} · {a.status||"posted"}</small></div><strong>{money(a.amount)}</strong></article>)}{!selectedAdjustments.length&&<p>No linked corrections recorded.</p>}</section></>}
      {inspectorTab==="audit"&&<><section><h3>Creation & attribution</h3><p>Created {stamp(selected.createdAt)} · Paid {stamp(selected.paidAt)}</p><p>Cashier {selected.cashierId||selected.createdBy||"—"} · Server {selected.serverId||"—"} · Terminal {selected.terminalId||"—"}</p><p>Shift {selected.shiftId||"—"} · Schema v{selected.schemaVersion||"unknown"}</p></section><section><h3>Audit events</h3>{!access.audit&&<p>Detailed audit log access requires the Admin audit-read permission.</p>}{selectedAudit.map(a=><article className="tsl-line" key={a.id}><div><b>{a.action}</b><small>{a.actorUid||"—"} · {stamp(a.createdAt)}</small></div></article>)}{access.audit&&!selectedAudit.length&&<p>No matching audit event was found.</p>}</section><section><h3>Discrepancy notes</h3>{selectedDiscrepancies.map(d=><article className="tsl-line" key={d.id}><div><b>{d.status||"open"} · {d.note}</b><small>{d.actorUid} · {stamp(d.createdAt)} {d.proofReference&&"· "+d.proofReference}</small></div></article>)}{!selectedDiscrepancies.length&&<p>No discrepancy notes.</p>}</section></>}
     </div>
     <footer className="tsl-inspector-foot"><button onClick={()=>goTo("guests","Customers & House Accounts")}><Wallet size={12}/> Customers / A/R</button><button onClick={()=>goTo("finance","Cash Management")}><Activity size={12}/> Cash Management</button></footer>
    </>}
   </aside>
  </section>
  <footer className="tsl-dock"><div><b>Reconciliation & handoff</b><small>Immutable sales entries · corrections are separate records</small></div><div><span>Variance vs latest Z: {zVariance===null?(cashReadings.length?cashReadings.length+" readings · comparison unavailable":"No Z-readings loaded"):money(zVariance)}</span><span>Unmatched tender flags: {ledger.reduce((n,x)=>n+tenderRows(x).filter(eligibleClearing).length,0)}</span><button onClick={exportCsv}><Download size={13}/> Export CSV</button><button onClick={()=>window.print()}><FileText size={13}/> Print / PDF</button><button onClick={()=>goTo("finance","Accounting & Tax")}><FileText size={13}/> Accounting & Tax</button></div><div><b>{filtered.length.toLocaleString()} rows</b><small>Ledger sync {lastSync?stamp(lastSync):"—"}</small><span className="tsl-sync"><i/> Live subscription</span></div></footer>
  {modal==="discrepancy"&&<div className="tsl-modal-backdrop" onMouseDown={e=>e.target===e.currentTarget&&Mo("")}><form className="tsl-modal" onSubmit={saveDiscrepancy}><header><div><small>RBAC-GATED / APPEND-ONLY</small><h2>Flag ledger discrepancy</h2></div><button type="button" onClick={()=>Mo("")}><X/></button></header><p>Record an investigation note against {refLabel(selected)}. The posted sale and its tender legs will not be changed.</p><label>Investigation note<textarea required value={note} onChange={e=>N(e.target.value)} rows="4"/></label><label>Proof reference URL (optional)<input value={proof} onChange={e=>Proof(e.target.value)} placeholder="https://…"/></label><footer><button type="button" onClick={()=>Mo("")}>Cancel</button><button className="tsl-primary" disabled={busy}>{busy?"Saving…":"Append discrepancy note"}</button></footer></form></div>}
  {modal==="correction"&&<div className="tsl-modal-backdrop" onMouseDown={e=>e.target===e.currentTarget&&Mo("")}><form className="tsl-modal" onSubmit={saveCorrection}><header><div><small>MANAGER / OWNER · APPEND-ONLY</small><h2>{correctionType==="void"?"Void sale":"Record refund"}</h2></div><button type="button" onClick={()=>Mo("")}><X/></button></header><p>This creates a linked financial correction. The original sale and tender records are not edited.</p><label>Correction type<select value={correctionType} onChange={e=>{CT(e.target.value);CA(e.target.value==="void"?Number(selected?.netSales||0).toFixed(2):"");}}><option value="refund">Partial / full refund</option><option value="void">Full sale void</option></select></label><label>Amount<input required type="number" min="0.01" max={Number(selected?.netSales||0)} step="0.01" value={correctionAmount} onChange={e=>CA(e.target.value)} readOnly={correctionType==="void"}/></label><label>Reason<textarea required rows="3" value={correctionReason} onChange={e=>CR(e.target.value)} placeholder="Explain the reason for this correction"/></label><label>Refund / void reference (optional)<input value={correctionReference} onChange={e=>CRf(e.target.value)} placeholder="Receipt, bank, wallet or manager reference"/></label><footer><button type="button" onClick={()=>Mo("")}>Cancel</button><button className="tsl-primary" disabled={busy}>{busy?"Recording…":"Append correction"}</button></footer></form></div>}
  {modal==="payout"&&<div className="tsl-modal-backdrop" onMouseDown={e=>e.target===e.currentTarget&&Mo("")}><form className="tsl-modal tsl-payout-modal" onSubmit={savePayoutBatch}><header><div><small>SETTLEMENT REVIEW / NO SOURCE MUTATION</small><h2>Record payout reconciliation batch</h2></div><button type="button" onClick={()=>Mo("")}><X/></button></header><div className="tsl-formgrid"><label>Provider<select value={batchProvider} onChange={e=>{BP(e.target.value);BI([]);}}><option>GrabFood</option><option>Foodpanda</option><option>Card</option></select></label><label>External batch / payout reference<input required value={batchRef} onChange={e=>BR(e.target.value)}/></label><label>Gross settlement amount<input required type="number" min="0.01" step="0.01" value={batchGross} onChange={e=>BG(e.target.value)}/></label><label>Fees / commission<input type="number" min="0" step="0.01" value={batchFee} onChange={e=>BF(e.target.value)}/></label></div><label>Review note<input value={batchNote} onChange={e=>BN(e.target.value)}/></label><div className="tsl-batch-matches"><b>Eligible transactions · expected {money(selectedBatchExpected)}</b>{ledger.filter(x=>tenderRows(x).some(t=>batchProvider==="GrabFood"?t.type==="grabfood":batchProvider==="Foodpanda"?t.type==="foodpanda":t.type==="card")).map(x=><label key={x.id}><input type="checkbox" checked={batchIds.includes(x.id)} onChange={()=>toggleBatch(x.id)}/><span>{refLabel(x)} · {x.customerName||x.channel||"Sale"}</span><strong>{money(tenderRows(x).filter(t=>batchProvider==="GrabFood"?t.type==="grabfood":batchProvider==="Foodpanda"?t.type==="foodpanda":t.type==="card").reduce((n,t)=>n+Number(t.amount||0),0))}</strong></label>)}</div><p>Expected provider tender total: {money(selectedBatchExpected)} · Recorded payout net: {money(Number(batchGross||0)-Number(batchFee||0))}. This creates a review record only; it does not mark source tender legs settled.</p><footer><button type="button" onClick={()=>Mo("")}>Cancel</button><button className="tsl-primary" disabled={busy}>{busy?"Recording…":"Save batch for review"}</button></footer></form></div>}
 </section>;
}
