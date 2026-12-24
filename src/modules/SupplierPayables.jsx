import React,{useEffect,useState} from "react";
import {addDoc,collection,doc,onSnapshot,serverTimestamp,Timestamp} from "firebase/firestore";
import {auth,db} from "../firebase";
import {recordSupplierPayment} from "../services/purchasingTransactions";
import {FileText,Wallet} from "lucide-react";

const STORE="burgr-labb";
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const today=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};

export default function SupplierPayables(){
  const [access,setAccess]=useState({ready:false,read:false,write:false});
  const [suppliers,setSuppliers]=useState([]);
  const [bills,setBills]=useState([]);
  const [payments,setPayments]=useState([]);
  const [supplierId,setSupplierId]=useState("");
  const [description,setDescription]=useState("");
  const [reference,setReference]=useState("");
  const [amount,setAmount]=useState("");
  const [billDate,setBillDate]=useState(today);
  const [paymentInputs,setPaymentInputs]=useState({});
  const [paymentIds,setPaymentIds]=useState({});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");

  useEffect(()=>{
    const user=auth.currentUser;
    if(!user){setAccess({ready:true,read:false,write:false});return;}
    let stops=[];
    const stop=onSnapshot(doc(db,"stores",STORE,"members",user.uid),snap=>{
      stops.forEach(fn=>fn());stops=[];
      const m=snap.exists()?snap.data():null;
      const active=m?.active===true,owner=active&&m?.role==="owner";
      const read=owner||(active&&m?.permissions?.purchasing?.read===true);
      const write=owner||(active&&m?.permissions?.purchasing?.write===true);
      setAccess({ready:true,read,write});
      if(!read){setSuppliers([]);setBills([]);setPayments([]);return;}
      const watch=(path,setter,label)=>stops.push(onSnapshot(
        collection(db,...path),
        s=>setter(s.docs.map(d=>({id:d.id,...d.data()}))),
        e=>setError(label+": "+e.message)
      ));
      watch(["stores",STORE,"purchasing","suppliers","records"],setSuppliers,"Suppliers");
      watch(["stores",STORE,"purchasing","bills","records"],setBills,"Supplier bills");
      watch(["stores",STORE,"purchasing","payments","records"],setPayments,"Supplier payments");
    },e=>{setAccess({ready:true,read:false,write:false});setError(e.message);});
    return()=>{stop();stops.forEach(fn=>fn());};
  },[]);

  async function saveBill(e){
    e.preventDefault();setError("");setMessage("");
    if(!access.write)return setError("Purchasing write permission is required.");
    const supplier=suppliers.find(s=>s.id===supplierId&&s.active!==false);
    const value=Number(amount);
    if(!supplier)return setError("Select an active supplier.");
    if(!description.trim())return setError("Enter the bill description.");
    if(!Number.isFinite(value)||value<=0)return setError("Enter a valid bill amount.");
    if(!billDate)return setError("Choose the bill date.");
    setBusy(true);
    try{
      await addDoc(collection(db,"stores",STORE,"purchasing","bills","records"),{
        supplierId:supplier.id,supplierName:supplier.name,
        description:description.trim(),invoiceReference:reference.trim(),
        amount:value,paidAmount:0,balance:value,status:"unpaid",
        billDate:Timestamp.fromDate(new Date(billDate+"T12:00:00")),
        createdAt:serverTimestamp(),createdBy:auth.currentUser.uid,
        updatedAt:serverTimestamp()
      });
      setDescription("");setReference("");setAmount("");
      setMessage("Supplier bill recorded as unpaid.");
    }catch(e){setError("Could not save bill: "+e.message);}
    finally{setBusy(false);}
  }

  async function payBill(bill){
    setError("");setMessage("");
    if(!access.write)return setError("Purchasing write permission is required.");
    const input=paymentInputs[bill.id]||{};
    const value=Number(input.amount);
    if(!Number.isFinite(value)||value<=0)return setError("Enter a payment amount greater than zero.");
    let paymentId=paymentIds[bill.id];
    if(!paymentId){
      paymentId=doc(collection(db,"stores",STORE,"purchasing","payments","records")).id;
      setPaymentIds(v=>({...v,[bill.id]:paymentId}));
    }
    setBusy(true);
    try{
      const result=await recordSupplierPayment({
        db,store:STORE,billId:bill.id,amount:value,paymentId,
        paymentDate:input.date||today(),method:input.method||"Unspecified",
        reference:input.reference||"",actorUid:auth.currentUser.uid
      });
      setPaymentIds(v=>{const n={...v};delete n[bill.id];return n;});
      setPaymentInputs(v=>({...v,[bill.id]:{...v[bill.id],amount:""}}));
      setMessage(result.duplicate?"Payment already processed; no duplicate deduction.":"Payment recorded and bill balance updated.");
    }catch(e){setError("Could not record payment: "+e.message);}
    finally{setBusy(false);}
  }

  if(!access.ready)return <section className="fa-panel"><p className="fa-empty">Checking Purchasing access…</p></section>;
  if(!access.read)return <section className="fa-panel"><p className="fa-empty">Purchasing read permission is required to view supplier bills.</p></section>;

  return <>
    {error&&<div className="fa-alert error">{error}</div>}
    {message&&<div className="fa-alert success">{message}</div>}
    <section className="fa-panel">
      <div className="fa-panel-title"><div><h2><FileText size={18}/> Record supplier bill</h2><p>Enter the actual supplier invoice. A purchase order or delivery receipt is not automatically a bill.</p></div></div>
      <form className="fa-form" onSubmit={saveBill}>
        <label>Supplier</label>
        <select required value={supplierId} onChange={e=>setSupplierId(e.target.value)}>
          <option value="">Select supplier</option>
          {suppliers.filter(s=>s.active!==false).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <label>Bill description</label>
        <input required value={description} onChange={e=>setDescription(e.target.value)} placeholder="Invoice / items billed"/>
        <div className="fa-form-row">
          <div><label>Invoice reference</label><input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Invoice number"/></div>
          <div><label>Bill amount (₱)</label><input required type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></div>
        </div>
        <label>Bill date</label><input type="date" value={billDate} onChange={e=>setBillDate(e.target.value)}/>
        <button className="fa-primary" disabled={busy||!access.write||!suppliers.some(s=>s.active!==false)}>{busy?"Saving…":"Record supplier bill"}</button>
      </form>
    </section>

    <section className="fa-panel">
      <div className="fa-panel-title"><div><h2><FileText size={18}/> Supplier bills & balances</h2><p>Outstanding = bill amount less recorded payments.</p></div></div>
      {!bills.length?<p className="fa-empty">No supplier bills recorded.</p>:<div className="fa-record-list">
        {[...bills].sort((a,b)=>(b.billDate?.seconds||0)-(a.billDate?.seconds||0)).map(b=>{
          const balance=Math.max(0,Number(b.balance??(Number(b.amount||0)-Number(b.paidAmount||0))));
          const input=paymentInputs[b.id]||{};
          return <div className="fa-record" key={b.id}>
            <div style={{flex:1}}>
              <strong>{b.supplierName||"Supplier"} · {b.description||"Supplier bill"}</strong>
              <small>{b.invoiceReference||"No invoice reference"} · {b.status||"unpaid"}</small>
              <small>Bill: {money(b.amount)} · Paid: {money(b.paidAmount)} · Balance: {money(balance)}</small>
              {balance>0&&<div className="fa-form" style={{marginTop:10}}>
                <label>Payment amount (₱)</label>
                <input type="number" min="0.01" max={balance} step="0.01" value={input.amount||""} onChange={e=>setPaymentInputs(v=>({...v,[b.id]:{...v[b.id],amount:e.target.value}}))}/>
                <label>Payment method</label>
                <input value={input.method||""} placeholder="Cash / bank / e-wallet" onChange={e=>setPaymentInputs(v=>({...v,[b.id]:{...v[b.id],method:e.target.value}}))}/>
                <label>Payment reference</label>
                <input value={input.reference||""} placeholder="Optional" onChange={e=>setPaymentInputs(v=>({...v,[b.id]:{...v[b.id],reference:e.target.value}}))}/>
                <label>Payment date</label>
                <input type="date" value={input.date||today()} onChange={e=>setPaymentInputs(v=>({...v,[b.id]:{...v[b.id],date:e.target.value}}))}/>
                <button type="button" className="fa-primary" disabled={busy||!access.write} onClick={()=>payBill(b)}>Record payment</button>
              </div>}
            </div>
            <b>{money(b.amount)}</b>
          </div>;
        })}
      </div>}
    </section>

    <section className="fa-panel">
      <div className="fa-panel-title"><div><h2><Wallet size={18}/> Supplier payment history</h2><p>Payments recorded against supplier bills.</p></div></div>
      {!payments.length?<p className="fa-empty">No supplier payments recorded.</p>:<div className="fa-record-list">
        {[...payments].sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0)).map(p=>
          <div className="fa-record" key={p.id}><div><strong>{p.supplierName||"Supplier"}</strong><small>{p.method||"Method unspecified"} · {p.reference||"No reference"} · {p.paymentDate||"Date unavailable"}</small></div><b>{money(p.amount)}</b></div>
        )}
      </div>}
    </section>
  </>;
}
