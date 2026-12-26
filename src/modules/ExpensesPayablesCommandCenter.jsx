import React,{useEffect,useMemo,useState} from "react";
import {addDoc,collection,doc,onSnapshot,serverTimestamp,Timestamp,updateDoc} from "firebase/firestore";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { buildAuditRecord } from "../services/auditRecords.js";
import { normalizeFirestoreError } from "../services/recordValidation.js";
import {recordSupplierPayment,recordSupplierPaymentBatch} from "../services/purchasingTransactions";
import {Activity,AlertTriangle,ArrowDownToLine,ArrowUpRight,CalendarDays,CheckCircle2,ChevronLeft,ChevronRight,Clock3,Download,FileText,Filter,LockKeyhole,Plus,Receipt,RefreshCw,Search,ShieldAlert,Wallet,X} from "lucide-react";
import "./expenses-payables-command-center.css";

const STORE = STORE_ID;
const MODES=[["all","All Bills & Expenses"],["ap","Accounts Payable"],["aging","Aging & Due Schedule"],["opex","Operating Expenses"],["recurring","Recurring & Fixed Bills"],["paid","Paid & Settled History"]];
const COSTS=["Unassigned / Review","Kitchen / COGS","Front-of-House","Delivery / Logistics","Rent & Utilities","Admin / Compliance","Marketing"];
const STATUSES=["Draft","Pending Approval","Unpaid","Partially Paid","Overdue","Scheduled","Disputed","Paid"];
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const dateOf=v=>v?.toDate?v.toDate():v instanceof Date?v:(typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)?new Date(v+"T12:00:00"):null);
const dayKey=v=>{const d=dateOf(v);return d?new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10):"";};
const today=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
const stamp=v=>{const d=dateOf(v);return d?d.toLocaleDateString("en-PH",{year:"numeric",month:"short",day:"numeric"}):"—";};
const balanceOf=b=>Math.max(0,Number(b.balance??(Number(b.amount||0)-Number(b.paidAmount||0))));
const dueDays=b=>{const d=dateOf(b.dueDate);return d?Math.floor((new Date(today()+"T12:00:00")-d)/86400000):null;};
const billStatus=b=>{if(b.status==="disputed"||b.disputed===true)return "Disputed";if(b.status==="draft")return "Draft";if(b.status==="pending_approval"||b.approvalStatus==="pending")return "Pending Approval";if(balanceOf(b)<=.009)return "Paid";if(Number(b.paidAmount||0)>0)return "Partially Paid";const late=dueDays(b);return late!==null&&late>0?"Overdue":b.status==="scheduled"?"Scheduled":"Unpaid";};
const csv=(name,rows)=>{const body=rows.map(r=>r.map(v=>'"'+String(v??"").replaceAll('"','""')+'"').join(",")).join("\r\n");const url=URL.createObjectURL(new Blob(["\ufeff"+body],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);};
const expenseCategory=e=>e.category||e.accountCode||"Uncategorised";
const taxClassOf=r=>{const v=String(r.taxStatus||r.supplierTaxStatus||"").toLowerCase();if(!v)return "not_recorded";if(["vatable","vat_registered","vat"].includes(v))return "VATable";if(["vat-exempt","vat_exempt"].includes(v))return "VAT-Exempt";if(["zero-rated","zero_rated"].includes(v))return "Zero-Rated";if(["non-vat","non_vat"].includes(v))return "Non-VAT";return r.taxStatus||r.supplierTaxStatus;};
const isOpen=b=>balanceOf(b)>.009&&billStatus(b)!=="Pending Approval";

export default function ExpensesPayablesCommandCenter(){
 const [access,setAccess]=useState({ready:false,financeRead:false,financeWrite:false,purchasingRead:false,purchasingWrite:false,manager:false,owner:false,auditRead:false});
 const [expenses,setExpenses]=useState([]),[bills,setBills]=useState([]),[payments,setPayments]=useState([]),[suppliers,setSuppliers]=useState([]),[orders,setOrders]=useState([]),[grns,setGrns]=useState([]),[audits,setAudits]=useState([]),[safeBalance,setSafeBalance]=useState(0);
 const [loading,setLoading]=useState(true),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [mode,setMode]=useState("all"),[search,setSearch]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState(""),[branch,setBranch]=useState("all"),[cost,setCost]=useState("all"),[status,setStatus]=useState("all"),[taxClass,setTaxClass]=useState("all"),[agingOnly,setAgingOnly]=useState(false),[page,setPage]=useState(0),[pageSize]=useState(25);
 const [selected,setSelected]=useState(null),[inspectorTab,setInspectorTab]=useState("lines"),[createOpen,setCreateOpen]=useState(false),[createType,setCreateType]=useState("bill"),[batchOpen,setBatchOpen]=useState(false),[disputeOpen,setDisputeOpen]=useState(false);
 const [form,setForm]=useState({supplierId:"",description:"",payee:"",reference:"",amount:"",billDate:today(),dueDate:"",category:"Unassigned / Review",costCenter:"Unassigned / Review",branchName:"Main",source:"direct_bill",poId:"",grnId:"",taxStatus:"",inputVat:"",ewtRate:"",ewtCode:"",ewtAmount:"",recurring:false,receiptUrl:"",fundingSource:"back_office_safe"});
 const [paymentForm,setPaymentForm]=useState({amount:"",method:"Bank Transfer",reference:"",date:today()});
 const [batchIds,setBatchIds]=useState({}),[disputeNote,setDisputeNote]=useState(""),[disputeProof,setDisputeProof]=useState("");

 useEffect(()=>{
  const user=auth.currentUser;if(!user){setAccess({ready:true});setLoading(false);setError("Please sign in again.");return;}
  let stops=[];
  const stop=onSnapshot(doc(db,"stores",STORE,"members",user.uid),snap=>{
   stops.forEach(fn=>fn());stops=[];
   const m=snap.exists()?snap.data():{},active=m.active===true,owner=active&&m.role==="owner",manager=active&&["owner","manager","admin"].includes(m.role),p=m.permissions||{};
   const financeRead=owner||(active&&p.finance?.read===true),financeWrite=owner||(active&&p.finance?.write===true),purchasingRead=owner||(active&&p.purchasing?.read===true),purchasingWrite=owner||(active&&p.purchasing?.write===true);
   const auditRead=owner||(active&&p.admin?.auditRead===true);
   setAccess({ready:true,financeRead,financeWrite,purchasingRead,purchasingWrite,manager,owner,auditRead});
   if(!financeRead&&!purchasingRead){setExpenses([]);setBills([]);setLoading(false);setError("Finance or Purchasing read permission is required.");return;}
   setError("");setLoading(true);
   const watch=(path,setter,label)=>stops.push(onSnapshot(collection(db,...path),s=>{setter(s.docs.map(d=>({id:d.id,...d.data()})));setLoading(false);},e=>{setLoading(false);setError(label+": "+e.message);}));
   if(financeRead){watch(["stores",STORE,"finance","expenses","records"],setExpenses,"Expenses");stops.push(onSnapshot(doc(db,"stores",STORE,"finance","safeBalance"),s=>setSafeBalance(Number(s.data()?.balance)||0),()=>setSafeBalance(0)));}
   else{setExpenses([]);setSafeBalance(0);}
   if(purchasingRead){watch(["stores",STORE,"purchasing","bills","records"],setBills,"Supplier bills");watch(["stores",STORE,"purchasing","payments","records"],setPayments,"Supplier payments");watch(["stores",STORE,"purchasing","suppliers","records"],setSuppliers,"Suppliers");watch(["stores",STORE,"purchasing","orders","records"],setOrders,"Purchase orders");watch(["stores",STORE,"purchasing","receipts","records"],setGrns,"Goods receipts");}
   else{setBills([]);setPayments([]);setSuppliers([]);setOrders([]);setGrns([]);}
   if(auditRead)watch(["stores",STORE,"auditLogs"],setAudits,"Audit trail");else setAudits([]);
  },e=>{setAccess({ready:true});setLoading(false);setError("Could not verify access: "+e.message);});
  return()=>{stop();stops.forEach(fn=>fn());};
 },[]);

 const rows=useMemo(()=>{
  const billRows=bills.map(b=>({id:b.id,kind:"bill",raw:b,ref:b.invoiceReference||b.billNumber||b.voucherNumber||b.id,source:b.source==="po_grn"||b.grnId||b.receiptId?"PO-linked GRN":b.source==="recurring"||b.recurringTemplate?"Recurring":"Direct bill",payee:b.supplierName||suppliers.find(s=>s.id===b.supplierId)?.name||"Supplier",category:b.category||"Supplier purchases",costCenter:b.costCenter||b.category||"Kitchen / COGS",date:b.billDate||b.createdAt,due:b.dueDate,gross:Number(b.amount||0),ewt:Number(b.ewtAmount||0),net:Math.max(0,Number(b.amount||0)-Number(b.ewtAmount||0)),balance:balanceOf(b),status:billStatus(b),branch:b.branchName||"Main",search:[b.id,b.invoiceReference,b.billNumber,b.voucherNumber,b.supplierName,b.poNumber,b.poId,b.grnId,b.ewtCode].join(" ").toLowerCase()}));
  const expenseRows=expenses.map(e=>({id:e.id,kind:"expense",raw:e,ref:e.supplierReference||e.voucherNumber||e.id,source:e.recurringTemplate?"Recurring":"Petty cash / direct expense",payee:e.supplierName||e.payee||"Operating expense",category:expenseCategory(e),costCenter:e.costCenter||expenseCategory(e),date:e.incurredAt||e.expenseDate||e.createdAt,due:e.dueDate,gross:Number(e.amount||0),ewt:Number(e.ewtAmount||0),net:Math.max(0,Number(e.amount||0)-Number(e.ewtAmount||0)),balance:0,status:"Paid",branch:e.branchName||"Main",search:[e.id,e.supplierReference,e.voucherNumber,e.supplierName,e.description,e.ewtCode].join(" ").toLowerCase()}));
  return [...billRows,...expenseRows].sort((a,b)=>(dateOf(b.date)?.getTime()||0)-(dateOf(a.date)?.getTime()||0));
 },[bills,expenses,suppliers]);
 const filtered=useMemo(()=>rows.filter(r=>{
  const d=dayKey(r.date),due=dayKey(r.due);
  if(from&&d&&d<from&&(!due||due<from))return false;if(to&&d&&d>to&&(!due||due>to))return false;
  if(branch!=="all"&&r.branch!==branch)return false;if(cost!=="all"&&!String(r.costCenter).toLowerCase().includes(cost.toLowerCase()))return false;
  if(status!=="all"&&r.status.toLowerCase().replaceAll(" ","_")!==status)return false;
  const recordedTax=taxClassOf(r.raw);if(taxClass!=="all"&&recordedTax!==taxClass)return false;
  if(agingOnly&&!(r.kind==="bill"&&r.balance>0&&dueDays(r.raw)!==null&&dueDays(r.raw)>=0))return false;
  if(mode==="ap"&&!(r.kind==="bill"&&isOpen(r.raw)))return false;
  if(mode==="aging"&&!(r.kind==="bill"&&r.balance>0&&dueDays(r.raw)!==null))return false;
  if(mode==="opex"&&r.kind!=="expense")return false;
  if(mode==="recurring"&&!r.raw.recurringTemplate&&!r.raw.recurring)return false;
  if(mode==="paid"&&r.status!=="Paid")return false;
  
  return !search||r.search.includes(search.toLowerCase());
 }),[rows,from,to,branch,cost,status,taxClass,agingOnly,mode,search]);
 useEffect(()=>setPage(0),[mode,search,from,to,branch,cost,status,agingOnly]);
 useEffect(()=>{if(selected&&!filtered.some(r=>r.kind===selected.kind&&r.id===selected.id))setSelected(null);},[filtered,selected]);
 const openBills=filtered.filter(r=>r.kind==="bill"&&r.balance>0&&r.status!=="Pending Approval"&&r.status!=="Disputed");
 const due7=filtered.filter(r=>r.kind==="bill"&&r.balance>0&&dueDays(r.raw)!==null&&dueDays(r.raw)>=-7&&dueDays(r.raw)<=0);
 const overdue=filtered.filter(r=>r.kind==="bill"&&r.balance>0&&dueDays(r.raw)>0);
 const opEx=filtered.filter(r=>r.kind==="expense").reduce((n,r)=>n+r.gross,0);
 const ewt=filtered.reduce((n,r)=>n+r.ewt,0),inputVat=filtered.reduce((n,r)=>n+Number(r.raw.inputVat||0),0);
 const grossOpen=openBills.reduce((n,r)=>n+r.balance,0),dueSoon=due7.reduce((n,r)=>n+r.balance,0),late=overdue.reduce((n,r)=>n+r.balance,0);
 const visible=filtered.slice(page*pageSize,(page+1)*pageSize),selectedRow=selected?rows.find(r=>r.kind===selected.kind&&r.id===selected.id):null;
 const relatedPayments=selectedRow?.kind==="bill"?payments.filter(p=>p.billId===selectedRow.id):[];
 const linkedPO=selectedRow?.kind==="bill"?orders.find(o=>o.id===(selectedRow.raw.poId||selectedRow.raw.orderId)):null;
 const linkedGRN=selectedRow?.kind==="bill"?grns.find(g=>g.id===(selectedRow.raw.grnId||selectedRow.raw.receiptId||selectedRow.raw.lastGrnId))||grns.find(g=>g.orderId===linkedPO?.id):null;
 const lineItems=selectedRow?.raw.lines||linkedGRN?.lines||linkedPO?.lines||[];
 const buckets=useMemo(()=>{const b=[0,0,0,0];filtered.filter(x=>x.kind==="bill"&&x.balance>0).forEach(x=>{const d=dueDays(x.raw);if(d===null||d<=0)b[0]+=x.balance;else if(d<=30)b[1]+=x.balance;else if(d<=60)b[2]+=x.balance;else b[3]+=x.balance;});return b;},[filtered]);
 const branches=[...new Set(rows.map(r=>r.branch).filter(Boolean))];
 const selectedBatch=bills.filter(b=>batchIds[b.id]&&isOpen(b)&&billStatus(b)!=="Disputed");
 const batchTotal=selectedBatch.reduce((n,b)=>n+balanceOf(b),0);

 function resetFilters(){setSearch("");setFrom("");setTo("");setBranch("all");setCost("all");setStatus("all");setTaxClass("all");setAgingOnly(false);setMode("all");}
 function exportRows(){csv("burgr-labb-expenses-payables.csv",[["Type","Bill / Voucher","Source","Payee","Category","Cost Center","Bill Date","Due Date","Branch","Gross PHP","EWT PHP","Net Payable PHP","Balance PHP","Status"],...filtered.map(r=>[r.kind,r.ref,r.source,r.payee,r.category,r.costCenter,dayKey(r.date),dayKey(r.due),r.branch,r.gross,r.ewt,r.net,r.balance,r.status])]);}
 async function saveRecord(e){
  e.preventDefault();setError("");setMessage("");
  const value=Number(form.amount);if(!Number.isFinite(value)||value<=0)return setError("Enter a bill or expense amount greater than zero.");
  if(!form.description.trim())return setError("Enter a description.");
  if(createType==="bill"&&!access.purchasingWrite)return setError("Purchasing write permission is required to record a supplier bill.");
  if(createType==="expense"&&!access.financeWrite)return setError("Finance write permission is required to record an expense.");
  const supplier=suppliers.find(s=>s.id===form.supplierId&&s.active!==false);
  if(createType==="bill"&&!supplier)return setError("Select an active supplier.");
  if(value>=500&&createType==="expense"&&!access.owner)return setError("Expenses of ₱500 or more require Owner approval.");
  if(form.ewtAmount&&(!Number.isFinite(Number(form.ewtAmount))||Number(form.ewtAmount)<0||Number(form.ewtAmount)>value))return setError("EWT amount must be between zero and the gross amount.");
  if(form.ewtRate!==""&&(!Number.isFinite(Number(form.ewtRate))||Number(form.ewtRate)<0||Number(form.ewtRate)>100))return setError("EWT rate must be between 0 and 100%.");
  if(form.inputVat!==""&&(!Number.isFinite(Number(form.inputVat))||Number(form.inputVat)<0))return setError("Input tax cannot be negative.");
  setBusy(true);
  try{
   if(createType==="bill"){
    const approved=access.manager;
    const billRef=await addDoc(collection(db,"stores",STORE,"purchasing","bills","records"),{
     supplierId:supplier.id,supplierName:supplier.name,description:form.description.trim(),invoiceReference:form.reference.trim(),amount:value,paidAmount:0,balance:value,
     status:approved?"unpaid":"pending_approval",approvalStatus:approved?"approved":"pending",approvedBy:approved?auth.currentUser.uid:null,approvedAt:approved?serverTimestamp():null,
     billDate:Timestamp.fromDate(new Date(form.billDate+"T12:00:00")),dueDate:form.dueDate||null,category:form.category,costCenter:form.costCenter,branchName:form.branchName||null,
     source:form.source,poId:form.poId||null,grnId:form.grnId||null,taxStatus:form.taxStatus||null,inputVat:form.inputVat===""?null:Number(form.inputVat),ewtRate:form.ewtRate===""?null:Number(form.ewtRate),ewtCode:form.ewtCode.trim()||null,ewtAmount:form.ewtAmount===""?null:Number(form.ewtAmount),
     recurringTemplate:form.recurring,receiptUrl:form.receiptUrl.trim()||null,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid
    });
    await addDoc(collection(db,"stores",STORE,"auditLogs"),buildAuditRecord({entityType:"supplier_bill",entityId:billRef.id,action:"supplier_bill_created",actorUid:auth.currentUser.uid,newValue:{supplierId:supplier.id,amount:value,status:approved?"unpaid":"pending_approval"},sourceModule:"finance",createdAt:serverTimestamp()}));
    setMessage(approved?"Supplier bill recorded.":"Supplier bill submitted for manager approval.");
   }else{
    const owner=access.owner;
    const expenseRef=await addDoc(collection(db,"stores",STORE,"finance","expenses","records"),{
     description:form.description.trim(),category:form.category,accountCode:form.category,costCenter:form.costCenter,branchName:form.branchName||null,
     amount:value,expenseDate:form.billDate,incurredAt:Timestamp.fromDate(new Date(form.billDate+"T12:00:00")),dueDate:form.dueDate||null,
     fundingSource:form.fundingSource,receiptUrl:form.receiptUrl.trim()||null,supplierName:form.payee.trim()||null,payee:form.payee.trim()||null,supplierReference:form.reference.trim()||null,
     supplierTaxStatus:form.taxStatus||null,inputVat:form.inputVat===""?null:Number(form.inputVat),ewtRate:form.ewtRate===""?0:Number(form.ewtRate),ewtCode:form.ewtCode.trim()||null,ewtAmount:form.ewtAmount===""?0:Number(form.ewtAmount),
     recurringTemplate:form.recurring,approvalStatus:"approved",approvedBy:auth.currentUser.uid,approvedAt:serverTimestamp(),createdAt:serverTimestamp(),createdBy:auth.currentUser.uid,
     audit:{created_by:auth.currentUser.uid,approved_by:auth.currentUser.uid,created_at:serverTimestamp()}
    });
    await addDoc(collection(db,"stores",STORE,"auditLogs"),buildAuditRecord({entityType:"operating_expense",entityId:expenseRef.id,action:"operating_expense_recorded",actorUid:auth.currentUser.uid,sourceModule:"finance",createdAt:serverTimestamp()}));
    setMessage("Operating expense recorded with audit metadata.");
   }
   setCreateOpen(false);setForm(v=>({...v,supplierId:"",description:"",payee:"",reference:"",amount:"",dueDate:"",poId:"",grnId:"",receiptUrl:"",ewtAmount:"",ewtCode:"",inputVat:""}));
  }catch(err){setError("Could not save record: "+err.message);}finally{setBusy(false);}
 }
 async function approveBill(b){
  if(!access.manager)return setError("Manager or Owner permission is required to approve bills.");
  setBusy(true);setError("");try{await updateDoc(doc(db,"stores",STORE,"purchasing","bills","records",b.id),{status:"unpaid",approvalStatus:"approved",approvedBy:auth.currentUser.uid,approvedAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});await addDoc(collection(db,"stores",STORE,"auditLogs"),buildAuditRecord({entityType:"supplier_bill",entityId:b.id,action:"supplier_bill_approved",actorUid:auth.currentUser.uid,sourceModule:"finance",createdAt:serverTimestamp()}));setMessage("Bill approved. Its original invoice amount remains unchanged.");}catch(e){setError(normalizeFirestoreError(e,"The finance action could not be completed."));}finally{setBusy(false);}
 }
 async function recordPayment(b){
  const amount=Number(paymentForm.amount||balanceOf(b));if(!Number.isFinite(amount)||amount<=0||amount>balanceOf(b)+.001)return setError("Enter a payment within the outstanding balance.");
  setBusy(true);setError("");setMessage("");try{
   const paymentId=doc(collection(db,"stores",STORE,"purchasing","payments","records")).id;
   if(paymentForm.method==="Cash (Back-office Safe)"){
    await recordSupplierPaymentBatch({db,store:STORE,payments:[{billId:b.id,amount,paymentId}],runId:doc(collection(db,"stores",STORE,"purchasing","paymentRuns","records")).id,method:paymentForm.method,paymentDate:paymentForm.date,reference:paymentForm.reference,actorUid:auth.currentUser.uid});
   }else await recordSupplierPayment({db,store:STORE,billId:b.id,amount,paymentId,paymentDate:paymentForm.date,method:paymentForm.method,reference:paymentForm.reference,actorUid:auth.currentUser.uid});
   setPaymentForm(v=>({...v,amount:"",reference:""}));setMessage("Payment recorded against this bill. The original bill reference is retained.");
  }catch(e){setError("Payment not posted: "+normalizeFirestoreError(e,"The payment could not be posted."));}finally{setBusy(false);}
 }
 async function runBatch(){
  if(!access.manager)return setError("Manager or Owner access is required for a batch payment run.");
  if(!selectedBatch.length)return setError("Select at least one approved, open bill.");
  setBusy(true);setError("");setMessage("");
  try{
   const items=selectedBatch.map(b=>({billId:b.id,amount:balanceOf(b),paymentId:doc(collection(db,"stores",STORE,"purchasing","payments","records")).id}));
   await recordSupplierPaymentBatch({db,store:STORE,payments:items,runId:doc(collection(db,"stores",STORE,"purchasing","paymentRuns","records")).id,method:"Cash (Back-office Safe)",paymentDate:today(),reference:"Batch payment run",actorUid:auth.currentUser.uid});
   setBatchIds({});setBatchOpen(false);setMessage("Batch payment run posted. Safe balance and each bill allocation were updated together.");
  }catch(e){setError("Batch not posted: "+normalizeFirestoreError(e,"The payment batch could not be posted."));}finally{setBusy(false);}
 }
 async function flagDispute(e){
  e.preventDefault();if(!access.manager)return setError("Manager or Owner access is required to place a bill on dispute hold.");
  if(!selectedRow||selectedRow.kind!=="bill")return;
  if(!disputeNote.trim())return setError("Enter the reason for the dispute.");
  setBusy(true);setError("");try{
   await addDoc(collection(db,"stores",STORE,"purchasing","billDisputes","records"),{billId:selectedRow.id,supplierId:selectedRow.raw.supplierId||null,note:disputeNote.trim(),proofUrl:disputeProof.trim()||null,status:"open",actorUid:auth.currentUser.uid,createdAt:serverTimestamp()});
   if(selectedRow.raw.status!=="disputed")await updateDoc(doc(db,"stores",STORE,"purchasing","bills","records",selectedRow.id),{status:"disputed",disputed:true,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});
   await addDoc(collection(db,"stores",STORE,"auditLogs"),buildAuditRecord({entityType:"supplier_bill",entityId:selectedRow.id,action:"supplier_bill_disputed",actorUid:auth.currentUser.uid,sourceModule:"finance",createdAt:serverTimestamp()}));
   setDisputeOpen(false);setDisputeNote("");setDisputeProof("");setMessage("Dispute hold recorded. No bill or payment history was deleted.");
  }catch(e){setError("Could not record dispute: "+normalizeFirestoreError(e,"The dispute could not be recorded."));}finally{setBusy(false);}
 }

 if(!access.ready)return <section className="epc-workspace"><p className="epc-empty">Checking Finance and Purchasing permissions…</p></section>;
 if(!access.financeRead&&!access.purchasingRead)return <section className="epc-workspace"><div className="epc-alert">{error||"Finance or Purchasing read permission is required."}</div></section>;
 return <section className="epc-workspace">
  <header className="epc-heading"><div><small>FINANCIAL OPERATIONS / ACCOUNTS PAYABLE</small><h1>Expenses & Payables</h1><p>Supplier obligations, operating spend, approvals and disbursement control.</p></div><span className="epc-live"><i/> LIVE RECORDS</span></header>
  {error&&<div className="epc-alert error"><AlertTriangle size={14}/>{error}<button onClick={()=>setError("")}><X size={13}/></button></div>}
  {message&&<div className="epc-alert success"><CheckCircle2 size={14}/>{message}<button onClick={()=>setMessage("")}><X size={13}/></button></div>}
  <section className="epc-filterbar">
   <nav className="epc-modes">{MODES.map(([id,label])=><button key={id} className={mode===id?"active":""} onClick={()=>setMode(id)}>{label}</button>)}</nav>
   <div className="epc-filters">
    <label><CalendarDays size={12}/> From <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
    <label>Branch <select value={branch} onChange={e=>setBranch(e.target.value)}><option value="all">All branches</option>{branches.map(v=><option key={v}>{v}</option>)}</select></label>
    <label>Cost center <select value={cost} onChange={e=>setCost(e.target.value)}><option value="all">All cost centers</option>{COSTS.map(v=><option key={v}>{v}</option>)}</select></label>
    <label>Tax <select value={taxClass} onChange={e=>setTaxClass(e.target.value)}><option value="all">All tax classes</option><option value="VATable">VATable</option><option value="VAT-Exempt">VAT-Exempt</option><option value="Non-VAT">Non-VAT</option><option value="Zero-Rated">Zero-Rated</option><option value="not_recorded">Not recorded</option></select></label>
    <label>Status <select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All statuses</option>{STATUSES.map(v=><option key={v} value={v.toLowerCase().replaceAll(" ","_")}>{v}</option>)}</select></label>
    <div className="epc-search"><Search size={13}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Bill / invoice, supplier, PO / GRN, EWT or voucher…"/><button onClick={resetFilters} title="Reset filters"><RefreshCw size={12}/></button></div>
    <button className="epc-utility" onClick={()=>setAgingOnly(v=>!v)}><Filter size={12}/>{agingOnly?"Aging: On":"Aging Toggle"}</button>
    {access.purchasingWrite&&<button className="epc-primary" onClick={()=>{setCreateType("bill");setCreateOpen(true);}}><Plus size={13}/> Record Bill</button>}
    {access.financeWrite&&<button className="epc-utility" onClick={()=>{setCreateType("expense");setCreateOpen(true);}}><Plus size={13}/> Record Expense</button>}
    {access.manager&&<button className="epc-utility" onClick={()=>setBatchOpen(true)}><Wallet size={12}/> Batch Payment Run</button>}
    <button className="epc-utility" disabled title="CSV import is held until supplier, invoice, tax and duplicate-reference validation is configured."><ArrowUpRight size={12}/> Import CSV</button><button className="epc-utility" onClick={exportRows}><Download size={12}/> Export CSV</button>
   </div>
  </section>
  <section className="epc-kpis">
   <article><small>TOTAL OPEN PAYABLES</small><strong>{money(grossOpen)}</strong><em>{openBills.length} open bills in current filter</em></article>
   <article><small>DUE WITHIN 7 DAYS</small><strong>{money(dueSoon)}</strong><em>{due7.length} bills due or due soon</em></article>
   <article><small>OVERDUE BALANCES</small><strong>{money(late)}</strong><em>{overdue.length} overdue bills</em></article>
   <article><small>PERIOD OPEX / NON-COGS</small><strong>{money(opEx)}</strong><em>Recorded expense entries</em></article>
   <article><small>EWT / INPUT TAX RECORDED</small><strong>{money(ewt+inputVat)}</strong><em>EWT {money(ewt)} · Input tax {money(inputVat)}</em></article>
  </section>
  <section className="epc-main">
   <div className="epc-ledger">
    <header><div><small>BILLS, EXPENSES & PAYOUTS</small><b>{filtered.length.toLocaleString("en-PH")} matching records</b></div><span>{loading?"Syncing…":"Live ledger"}</span></header>
    <div className="epc-table-wrap"><table><thead><tr><th>Bill / Ref & Source</th><th>Payee / Supplier</th><th>Category / Cost Center</th><th>Bill / Due Date</th><th>Gross / EWT / Net</th><th>Status</th><th>Action</th></tr></thead>
     <tbody>{visible.map(r=><tr key={r.kind+":"+r.id} className={selected?.kind===r.kind&&selected?.id===r.id?"selected":""} onClick={()=>{setSelected({kind:r.kind,id:r.id});setInspectorTab("lines");}}>
      <td><b>{r.ref}</b><small>{r.source} · {r.kind==="bill"?"Supplier bill":"Operating expense"}</small></td><td><b>{r.payee}</b><small>{r.branch}</small></td><td><b>{r.category}</b><small>{r.costCenter}</small></td><td><b>{stamp(r.date)}</b><small>Due {stamp(r.due)}{r.kind==="bill"&&dueDays(r.raw)>0?" · "+dueDays(r.raw)+"d late":r.kind==="bill"&&dueDays(r.raw)<0&&dueDays(r.raw)>=-7?" · due in "+Math.abs(dueDays(r.raw))+"d":""}</small></td><td><b>{money(r.gross)}</b><small>EWT {money(r.ewt)} · Net {money(r.net)}</small></td><td><span className={"epc-status "+r.status.toLowerCase().replaceAll(" ","_")}>{r.status}</span></td><td><button className="epc-row-action" onClick={e=>{e.stopPropagation();setSelected({kind:r.kind,id:r.id});setInspectorTab("payments");}}>{r.kind==="bill"&&r.balance>0?"Review / Pay":"Inspect"}</button></td>
     </tr>)}{!visible.length&&<tr><td colSpan="7" className="epc-empty">No matching bills or expenses. Existing records are not altered by filters.</td></tr>}</tbody></table></div>
    <footer><span>{filtered.length} rows · Page {page+1} / {Math.max(1,Math.ceil(filtered.length/pageSize))}</span><div><button disabled={page===0} onClick={()=>setPage(p=>Math.max(0,p-1))}><ChevronLeft size={13}/></button><button disabled={(page+1)*pageSize>=filtered.length} onClick={()=>setPage(p=>p+1)}><ChevronRight size={13}/></button></div></footer>
   </div>
   <aside className="epc-inspector">
    {selectedRow?<><header><div><small>{selectedRow.kind==="bill"?"SUPPLIER BILL / PAYABLE":"OPERATING EXPENSE"}</small><h2>{selectedRow.ref}</h2><p>{selectedRow.payee} · {selectedRow.status}</p></div><span className="epc-lock"><LockKeyhole size={11}/> SOURCE RECORD</span></header>
     <div className="epc-actions">
      {selectedRow.kind==="bill"&&selectedRow.status==="Pending Approval"&&access.manager&&<button onClick={()=>approveBill(selectedRow.raw)} disabled={busy}><CheckCircle2 size={12}/> Approve Bill</button>}
      {selectedRow.kind==="bill"&&selectedRow.balance>0&&selectedRow.status!=="Pending Approval"&&selectedRow.status!=="Disputed"&&access.purchasingWrite&&<button onClick={()=>setInspectorTab("payments")}><Wallet size={12}/> Pay / Schedule</button>}
      {selectedRow.kind==="bill"&&access.manager&&selectedRow.status!=="Pending Approval"&&selectedRow.status!=="Paid"&&<button onClick={()=>setDisputeOpen(true)}><ShieldAlert size={12}/> Flag Dispute</button>}
      {selectedRow.raw.receiptUrl&&<button onClick={()=>window.open(selectedRow.raw.receiptUrl,"_blank","noopener,noreferrer")}><Receipt size={12}/> View Proof</button>}
     </div>
     <nav className="epc-tabs">{[["lines","Lines & Cost"],["tax","Tax / EWT & Match"],["payments","Payments"],["audit","Audit Trail"]].map(([id,label])=><button key={id} className={inspectorTab===id?"active":""} onClick={()=>setInspectorTab(id)}>{label}</button>)}</nav>
     <div className="epc-inspector-body">
      {inspectorTab==="lines"&&<><section><h3>Bill / expense breakdown</h3><div className="epc-detail"><span>Payee</span><b>{selectedRow.payee}</b></div><div className="epc-detail"><span>Source</span><b>{selectedRow.source}</b></div><div className="epc-detail"><span>Category</span><b>{selectedRow.category}</b></div><div className="epc-detail"><span>Cost center</span><b>{selectedRow.costCenter}</b></div><div className="epc-detail"><span>Branch</span><b>{selectedRow.branch}</b></div></section>
       <section><h3>Itemized lines / source mapping</h3>{lineItems.length?lineItems.map((l,i)=><div className="epc-detail" key={l.productId||l.id||i}><div><b>{l.productName||l.name||l.description||"Line item"}</b><small>{l.sku||l.productId||""} · Qty {l.receivedQty??l.orderedQty??l.quantity??"—"} × {money(l.unitCost??l.price??0)}</small></div><strong>{money(Number(l.receivedQty??l.orderedQty??l.quantity??0)*Number(l.unitCost??l.price??0))}</strong></div>):<p>No item-level lines are stored on this record. No lines are inferred.</p>}</section>
       <div className="epc-totals"><span>Gross amount <b>{money(selectedRow.gross)}</b></span><span>EWT / deductions <b>{money(selectedRow.ewt)}</b></span><span>Net payable <b>{money(selectedRow.net)}</b></span><span>Outstanding <b>{money(selectedRow.balance)}</b></span></div></>}
      {inspectorTab==="tax"&&<><section><h3>Tax and withholding fields</h3><div className="epc-detail"><span>Tax status</span><b>{selectedRow.raw.taxStatus||selectedRow.raw.supplierTaxStatus||"Not recorded"}</b></div><div className="epc-detail"><span>Input VAT</span><b>{selectedRow.raw.inputVat===undefined||selectedRow.raw.inputVat===null?"Not recorded":money(selectedRow.raw.inputVat)}</b></div><div className="epc-detail"><span>EWT rate</span><b>{selectedRow.raw.ewtRate===undefined||selectedRow.raw.ewtRate===null?"Not recorded":selectedRow.raw.ewtRate+"%"}</b></div><div className="epc-detail"><span>EWT amount</span><b>{(selectedRow.raw.ewtAmount===undefined||selectedRow.raw.ewtAmount===null)?"Not recorded":money(selectedRow.raw.ewtAmount)}</b></div><div className="epc-detail"><span>EWT code</span><b>{selectedRow.raw.ewtCode||"Not recorded"}</b></div></section>
       <section><h3>PO / GRN three-way match</h3><div className="epc-detail"><span>Linked PO</span><b>{linkedPO?.poNumber||selectedRow.raw.poId||"Not linked"}</b></div><div className="epc-detail"><span>Linked GRN</span><b>{linkedGRN?.id||selectedRow.raw.grnId||"Not linked"}</b></div><div className="epc-detail"><span>PO total</span><b>{linkedPO?money(linkedPO.total):"Unavailable"}</b></div><div className="epc-detail"><span>GRN invoice amount</span><b>{linkedGRN?.invoice?.amount!==undefined?money(linkedGRN.invoice.amount):"Not recorded"}</b></div><p>Matching is displayed from linked records only. Quantity and price variances require review; no automatic match is asserted.</p></section></>}
      {inspectorTab==="payments"&&<><section><h3>Payment history & allocations</h3>{relatedPayments.length?relatedPayments.map(p=><div className="epc-detail" key={p.id}><div><b>{money(p.amount)}</b><small>{p.method||"Method not recorded"} · {p.reference||"No reference"} · {p.paymentDate||stamp(p.createdAt)}</small></div><span>{p.paymentRunId?"Batch run": "Bill payment"}</span></div>):<p>No payments are recorded against this bill.</p>}</section>
       {selectedRow.kind==="bill"&&selectedRow.balance>0&&selectedRow.status!=="Disputed"&&selectedRow.status!=="Pending Approval"&&access.purchasingWrite&&<form className="epc-payment-form" onSubmit={e=>{e.preventDefault();recordPayment(selectedRow.raw);}}><h3>Record payment</h3><label>Amount (₱)<input type="number" min="0.01" max={selectedRow.balance} step="0.01" value={paymentForm.amount} onChange={e=>setPaymentForm(v=>({...v,amount:e.target.value}))} placeholder={String(selectedRow.balance.toFixed(2))}/></label><label>Method<select value={paymentForm.method} onChange={e=>setPaymentForm(v=>({...v,method:e.target.value}))}><option>Bank Transfer</option><option>GCash / Maya</option><option>Check</option><option>Credit Memo</option>{access.manager&&<option>Cash (Back-office Safe)</option>}</select></label><label>Reference<input value={paymentForm.reference} onChange={e=>setPaymentForm(v=>({...v,reference:e.target.value}))}/></label><label>Payment date<input type="date" value={paymentForm.date} onChange={e=>setPaymentForm(v=>({...v,date:e.target.value}))}/></label><button className="epc-primary" disabled={busy}>Post Payment</button></form>}
      </>}
      {inspectorTab==="audit"&&<><section><h3>Creation and approval</h3><div className="epc-detail"><span>Created by</span><b>{selectedRow.raw.createdBy||"Not recorded"}</b></div><div className="epc-detail"><span>Created</span><b>{stamp(selectedRow.raw.createdAt)}</b></div><div className="epc-detail"><span>Approved by</span><b>{selectedRow.raw.approvedBy||"Not recorded"}</b></div><div className="epc-detail"><span>Approved at</span><b>{stamp(selectedRow.raw.approvedAt)}</b></div></section><section><h3>Audit events</h3>{access.auditRead?audits.filter(a=>a.entityId===selectedRow.id).slice(0,20).map(a=><div className="epc-detail" key={a.id}><div><b>{a.action||a.entityType}</b><small>{a.actorUid||"Unknown actor"} · {stamp(a.createdAt)}</small></div></div>):<p>Detailed audit events require Admin audit-read permission. Source attribution above remains visible where stored.</p>}</section></>}
     </div>
    </>:<div className="epc-inspector-empty"><Receipt size={26}/><b>Select a bill or expense</b><span>Review cost mapping, tax fields, payments and audit details.</span></div>}
   </aside>
  </section>
  <section className="epc-dock"><div><b>Aging buckets</b><span>Current {money(buckets[0])} · 1–30 {money(buckets[1])} · 31–60 {money(buckets[2])} · 61–90+ {money(buckets[3])}</span><small>{grns.length?grns.filter(g=>!bills.some(b=>b.grnId===g.id||b.receiptId===g.id||((b.poId||b.orderId)&&g.orderId===(b.poId||b.orderId)))).length+" GRNs not linked to a supplier bill":"No GRNs loaded"}</small></div><div><button onClick={exportRows}><Download size={12}/> Export Payables Pack (CSV)</button><button onClick={()=>window.print()}><FileText size={12}/> Print / PDF</button><button disabled title="Automatic journal posting is not connected.">Push Approved Entries to Accounting & Tax</button><span>Accounting & Tax handoff: source fields only; no automatic journal posting.</span></div><div><b>{filtered.length} rows loaded</b><small className="epc-sync"><i/> {loading?"Syncing records…":"Live Firestore sync"}</small></div></section>

  {createOpen&&<div className="epc-modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setCreateOpen(false);}}><form className="epc-modal" onSubmit={saveRecord}><header><div><small>NEW RECORD</small><h2>{createType==="bill"?"Record supplier bill":"Record operating expense"}</h2></div><button type="button" onClick={()=>setCreateOpen(false)}><X size={16}/></button></header>
   {createType==="bill"&&<label>Supplier<select required value={form.supplierId} onChange={e=>setForm(v=>({...v,supplierId:e.target.value}))}><option value="">Select supplier</option>{suppliers.filter(s=>s.active!==false).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
   <label>Description / invoice lines<input required value={form.description} onChange={e=>setForm(v=>({...v,description:e.target.value}))}/></label>
   {createType==="expense"&&<label>Payee / vendor<input value={form.payee} onChange={e=>setForm(v=>({...v,payee:e.target.value}))}/></label>}
   <div className="epc-formgrid"><label>Bill / expense reference<input value={form.reference} onChange={e=>setForm(v=>({...v,reference:e.target.value}))}/></label><label>Gross amount (₱)<input type="number" min="0.01" step="0.01" required value={form.amount} onChange={e=>setForm(v=>({...v,amount:e.target.value}))}/></label>
   <label>Bill date<input type="date" value={form.billDate} onChange={e=>setForm(v=>({...v,billDate:e.target.value}))}/></label><label>Due date<input type="date" value={form.dueDate} onChange={e=>setForm(v=>({...v,dueDate:e.target.value}))}/></label>
   <label>Category<select value={form.category} onChange={e=>setForm(v=>({...v,category:e.target.value,costCenter:e.target.value}))}>{["Kitchen / COGS","Food ingredients","Packaging & supplies","Front-of-House","Delivery / Logistics","Rent & Utilities","Admin / Compliance","Marketing","Repairs & Maintenance","Other"].map(x=><option key={x}>{x}</option>)}</select></label><label>Cost center<select value={form.costCenter} onChange={e=>setForm(v=>({...v,costCenter:e.target.value}))}>{COSTS.map(x=><option key={x}>{x}</option>)}</select></label>
   <label>Branch<input value={form.branchName} onChange={e=>setForm(v=>({...v,branchName:e.target.value}))}/></label><label>Tax status<select value={form.taxStatus} onChange={e=>setForm(v=>({...v,taxStatus:e.target.value}))}><option value="">Not specified</option><option>VATable</option><option>VAT-Exempt</option><option>Non-VAT</option><option>Zero-Rated</option></select></label>
   <label>Input tax (₱)<input type="number" min="0" step="0.01" value={form.inputVat} onChange={e=>setForm(v=>({...v,inputVat:e.target.value}))}/></label><label>EWT rate (%)<input type="number" min="0" max="100" step="0.01" value={form.ewtRate} onChange={e=>setForm(v=>({...v,ewtRate:e.target.value}))}/></label>
   <label>EWT code<input value={form.ewtCode} onChange={e=>setForm(v=>({...v,ewtCode:e.target.value}))}/></label><label>EWT amount (₱)<input type="number" min="0" step="0.01" value={form.ewtAmount} onChange={e=>setForm(v=>({...v,ewtAmount:e.target.value}))}/></label><label>Linked PO ID<input value={form.poId} onChange={e=>setForm(v=>({...v,poId:e.target.value}))}/></label>
   <label>Linked GRN ID<input value={form.grnId} onChange={e=>setForm(v=>({...v,grnId:e.target.value}))}/></label><label>Source<select value={form.source} onChange={e=>setForm(v=>({...v,source:e.target.value}))}><option value="direct_bill">Direct bill</option><option value="po_grn">PO-linked GRN</option><option value="recurring">Recurring</option></select></label></div>
   <label>Proof / receipt URL<input type="url" value={form.receiptUrl} onChange={e=>setForm(v=>({...v,receiptUrl:e.target.value}))} placeholder="Optional document reference"/></label>
   <label className="epc-check"><input type="checkbox" checked={form.recurring} onChange={e=>setForm(v=>({...v,recurring:e.target.checked}))}/> Mark as recurring / fixed bill template (no automatic recurrence created)</label>
   <p>New supplier bills created by non-managers remain pending approval. Existing bill, expense, payment, PO, GRN and audit records are not overwritten.</p><footer><button type="button" onClick={()=>setCreateOpen(false)}>Cancel</button><button className="epc-primary" disabled={busy}>{busy?"Saving…":"Save record"}</button></footer>
  </form></div>}
  {batchOpen&&<div className="epc-modal-backdrop"><section className="epc-modal"><header><div><small>DISBURSEMENT CONTROL</small><h2>Batch payment run</h2></div><button onClick={()=>setBatchOpen(false)}><X size={16}/></button></header><p>Select approved supplier bills. This run pays from the recorded back-office safe balance only; bank and e-wallet balances are not connected for automated verification.</p>
   <div className="epc-batch-list">{bills.filter(b=>isOpen(b)&&billStatus(b)!=="Disputed").map(b=><label key={b.id}><input type="checkbox" checked={!!batchIds[b.id]} onChange={e=>setBatchIds(v=>({...v,[b.id]:e.target.checked}))}/><span>{b.supplierName||"Supplier"} · {b.invoiceReference||b.id}</span><b>{money(balanceOf(b))}</b></label>)}</div>
   <div className="epc-totals"><span>Selected bills <b>{selectedBatch.length}</b></span><span>Batch total <b>{money(batchTotal)}</b></span><span>Safe balance <b>{money(safeBalance)}</b></span><span>Remaining after run <b>{money(safeBalance-batchTotal)}</b></span></div>
   {batchTotal>safeBalance&&<p className="epc-warning">Insufficient recorded safe funds. The batch cannot be posted.</p>}<footer><button onClick={()=>setBatchOpen(false)}>Cancel</button><button className="epc-primary" disabled={busy||!selectedBatch.length||batchTotal>safeBalance} onClick={runBatch}>{busy?"Posting…":"Verify & Post Batch"}</button></footer>
  </section></div>}
  {disputeOpen&&<div className="epc-modal-backdrop"><form className="epc-modal" onSubmit={flagDispute}><header><div><small>SUPPLIER EXCEPTION</small><h2>Flag bill dispute</h2></div><button type="button" onClick={()=>setDisputeOpen(false)}><X size={16}/></button></header><p>Disputed bills are placed on hold for payment. The source bill and prior payments remain retained.</p><label>Investigation note<textarea required value={disputeNote} onChange={e=>setDisputeNote(e.target.value)}/></label><label>Proof reference URL<input type="url" value={disputeProof} onChange={e=>setDisputeProof(e.target.value)}/></label><footer><button type="button" onClick={()=>setDisputeOpen(false)}>Cancel</button><button className="epc-primary" disabled={busy}>Save dispute hold</button></footer></form></div>}
 </section>;
}
