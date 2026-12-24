import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { addDoc, collection, doc, onSnapshot, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { Plus, Truck, Search, Save, History, ShieldCheck } from "lucide-react";

const STORE = "burgr-labb";
const CATEGORIES = ["Meat & Poultry","Bakery / Buns","Produce","Dairy / Cheese","Dry Goods / Sauces","Beverages","Packaging / Takeout Supplies","Cleaning / Maintenance","Other"];
const CHANNELS = ["SMS","Messenger","Email","Portal","Walk-in / Market Run","Viber","WhatsApp"];
const TERMS = ["COD","Net 7","Net 15","Net 30","Prepaid / Deposit"];
const DAYS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const money = n => "₱" + Number(n || 0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const blank = { name:"", registeredName:"", categories:["Other"], status:"active", contact:"", phone:"", messenger:"", whatsapp:"", viber:"", email:"", billingContact:"", billingPhone:"", billingEmail:"", orderChannel:"SMS", address:"", pickupNotes:"", cutoff:"15:00", deliveryDays:["Mon","Tue","Wed","Thu","Fri"], leadTimeDays:"1", terms:"COD", moq:"", freeDeliveryThreshold:"", deliveryFee:"", payoutType:"", payoutName:"", payoutDetails:"", tin:"", vatStatus:"non_vat", invoicePrefix:"", notes:"" };
const path = (...p) => ["stores",STORE,...p];

export default function Suppliers() {
  const [suppliers,setSuppliers] = useState([]);
  const [items,setItems] = useState([]);
  const [prices,setPrices] = useState([]);
  const [role,setRole] = useState("");
  const [form,setForm] = useState(blank);
  const [editing,setEditing] = useState("");
  const [selected,setSelected] = useState("");
  const [query,setQuery] = useState("");
  const [tab,setTab] = useState("directory");
  const [skuId,setSkuId] = useState("");
  const [primaryId,setPrimaryId] = useState("");
  const [backupIds,setBackupIds] = useState([]);
  const [priceForm,setPriceForm] = useState({supplierId:"",itemId:"",purchaseUnit:"",purchaseToBase:"1",unitPrice:"",effectiveDate:new Date().toISOString().slice(0,10),source:"Manual price update"});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");

  useEffect(()=>onSnapshot(collection(db,...path("purchasing","suppliers","records")),s=>setSuppliers(s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.name||"").localeCompare(b.name||""))),e=>setError("Supplier access error: "+e.message)),[]);
  useEffect(()=>onSnapshot(collection(db,...path("inventory")),s=>setItems(s.docs.map(d=>({id:d.id,...d.data()})).filter(x=>x.recordType==="raw_material"||x.isMenuItem!==true).sort((a,b)=>(a.name||"").localeCompare(b.name||""))),e=>setError("Inventory access error: "+e.message)),[]);
  useEffect(()=>onSnapshot(doc(db,...path("members",auth.currentUser?.uid||"_")),s=>setRole(s.exists()?s.data().role||"":""),()=>setRole("")),[]);
  useEffect(()=>{
    if(!selected){setPrices([]);return;}
    return onSnapshot(collection(db,...path("purchasing","suppliers","records",selected,"priceHistory")),s=>setPrices(s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.effectiveDate||"").localeCompare(a.effectiveDate||""))),e=>setError("Price history access error: "+e.message));
  },[selected]);

  const manager = ["owner","manager"].includes(role);
  const activeSuppliers = suppliers.filter(s=>s.status==="active" || (!s.status && s.active!==false));
  const filtered = useMemo(()=>suppliers.filter(s=>[s.name,s.registeredName,s.contact,s.phone,...(s.categories||[])].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase()))),[suppliers,query]);
  const selectedSupplier = suppliers.find(s=>s.id===selected);
  const selectedPrices = prices.filter(p=>!skuId||p.inventorySkuId===skuId);
  const priceTrend = selectedPrices.slice(0,20);
  const priceStats = selectedPrices.filter(p=>Number.isFinite(Number(p.pricePerBaseUnit))).map(p=>Number(p.pricePerBaseUnit));
  const latestPrice = priceStats[0];
  const previousPrice = priceStats[1];
  const variance = latestPrice!=null&&previousPrice>0?(latestPrice/previousPrice-1)*100:null;

  function setField(key,value){setForm(v=>({...v,[key]:value}));}
  function startNew(){setEditing("");setForm(blank);}
  function editSupplier(s){
    setEditing(s.id);setForm({...blank,...s,categories:s.categories||[],deliveryDays:s.deliveryDays||[]});
    setSelected(s.id);setTab("directory");
  }
  function toggleArray(key,value){
    setField(key,form[key].includes(value)?form[key].filter(x=>x!==value):[...form[key],value]);
  }
  async function saveSupplier(e){
    e.preventDefault();setError("");setMessage("");
    if(!manager)return setError("Only an owner or manager can add or edit supplier master records.");
    if(!form.name.trim())return setError("Supplier name is required.");
    if(!form.categories.length)return setError("Choose at least one supplier category.");
    const lead=Number(form.leadTimeDays||0);
    if(!Number.isFinite(lead)||lead<0)return setError("Lead time must be zero or greater.");
    setBusy(true);
    try{
      const data={...form,name:form.name.trim(),registeredName:form.registeredName.trim(),leadTimeDays:lead,moq:form.moq===""?null:Number(form.moq),freeDeliveryThreshold:form.freeDeliveryThreshold===""?null:Number(form.freeDeliveryThreshold),deliveryFee:form.deliveryFee===""?null:Number(form.deliveryFee),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null};
      if(editing){
        const old=suppliers.find(s=>s.id===editing)||{};
        await updateDoc(doc(db,...path("purchasing","suppliers","records",editing)),data);
        await addDoc(collection(db,...path("auditLogs")), {entityType:"supplier",entityId:editing,action:"supplier_updated",actorUid:auth.currentUser?.uid||null,oldValue:{name:old.name,status:old.status,terms:old.terms,leadTimeDays:old.leadTimeDays},newValue:{name:data.name,status:data.status,terms:data.terms,leadTimeDays:data.leadTimeDays},createdAt:serverTimestamp()});
        setMessage("Supplier profile updated and audit event recorded.");
      }else{
        const ref=doc(collection(db,...path("purchasing","suppliers","records")));
        await setDoc(ref,{...data,active:data.status==="active",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||null});
        await addDoc(collection(db,...path("auditLogs")),{entityType:"supplier",entityId:ref.id,action:"supplier_created",actorUid:auth.currentUser?.uid||null,newValue:{name:data.name,status:data.status,categories:data.categories},createdAt:serverTimestamp()});
        setSelected(ref.id);setMessage("Supplier profile created.");
      }
      setEditing("");setForm(blank);
    }catch(e){setError("Could not save supplier: "+e.message);}
    finally{setBusy(false);}
  }
  async function changeStatus(s,status){
    if(!manager)return setError("Only an owner or manager can change supplier status.");
    setError("");setMessage("");
    try{
      await updateDoc(doc(db,...path("purchasing","suppliers","records",s.id)),{status,active:status==="active",updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null});
      await addDoc(collection(db,...path("auditLogs")),{entityType:"supplier",entityId:s.id,action:"supplier_status_changed",actorUid:auth.currentUser?.uid||null,oldValue:{status:s.status||"active"},newValue:{status},createdAt:serverTimestamp()});
      setMessage("Supplier status changed. Historical records are retained.");
    }catch(e){setError("Could not change status: "+e.message);}
  }
  async function saveSkuMapping(e){
    e.preventDefault();setError("");setMessage("");
    if(!manager)return setError("Only an owner or manager can change supplier SKU mappings.");
    if(!skuId)return setError("Choose an inventory SKU.");
    if(primaryId&&backupIds.includes(primaryId))return setError("Primary supplier cannot also be a backup.");
    setBusy(true);
    try{
      const old=items.find(x=>x.id===skuId)||{};
      const primary= suppliers.find(s=>s.id===primaryId);\n      await updateDoc(doc(db,...path("inventory",skuId)),{primarySupplierId:primaryId||null,backupSupplierIds:backupIds,leadTimeDays:primary?Number(primary.leadTimeDays||0):null,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null});
      await addDoc(collection(db,...path("auditLogs")),{entityType:"inventory_supplier_mapping",entityId:skuId,action:"supplier_mapping_updated",actorUid:auth.currentUser?.uid||null,oldValue:{primarySupplierId:old.primarySupplierId||null,backupSupplierIds:old.backupSupplierIds||[]},newValue:{primarySupplierId:primaryId||null,backupSupplierIds:backupIds},createdAt:serverTimestamp()});
      setMessage("Primary and backup supplier mapping saved.");
    }catch(e){setError("Could not save SKU mapping: "+e.message);}
    finally{setBusy(false);}
  }
  async function savePrice(e){
    e.preventDefault();setError("");setMessage("");
    if(!manager)return setError("Only an owner or manager can add supplier price records.");
    const supplier=suppliers.find(s=>s.id===priceForm.supplierId);
    const item=items.find(x=>x.id===priceForm.itemId);
    const price=Number(priceForm.unitPrice),factor=Number(priceForm.purchaseToBase);
    if(!supplier||!item)return setError("Select a supplier and inventory SKU.");
    if(!priceForm.purchaseUnit.trim()||!Number.isFinite(price)||price<0||!Number.isFinite(factor)||factor<=0)return setError("Enter a valid purchase unit, price and base-unit conversion.");
    const pricePerBaseUnit=price/factor;
    setBusy(true);
    try{
      await addDoc(collection(db,...path("purchasing","suppliers","records",supplier.id,"priceHistory")),{supplierId:supplier.id,supplierName:supplier.name,inventorySkuId:item.id,inventorySkuName:item.name,purchaseUnit:priceForm.purchaseUnit.trim(),purchaseToBase:factor,unitPrice:price,pricePerBaseUnit,baseUnit:item.baseUnit||item.unit||"unit",effectiveDate:priceForm.effectiveDate,source:priceForm.source.trim(),createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||null});
      await addDoc(collection(db,...path("auditLogs")),{entityType:"supplier_price",entityId:supplier.id,action:"supplier_price_added",actorUid:auth.currentUser?.uid||null,newValue:{inventorySkuId:item.id,unitPrice:price,pricePerBaseUnit,effectiveDate:priceForm.effectiveDate},createdAt:serverTimestamp()});
      setMessage("New supplier price appended. Previous prices remain unchanged.");
    }catch(e){setError("Could not save supplier price: "+e.message);}
    finally{setBusy(false);}
  }

  return <section className="ic-workspace">
    <div className="ic-heading"><div><div className="eyebrow">SUPPLY CHAIN · PURCHASING</div><h1>Suppliers</h1><p className="lead">Supplier master data, delivery rules, SKU sourcing and historical price comparisons.</p></div></div>
    {error&&<div className="ic-alert error">{error}</div>}{message&&<div className="ic-alert success">{message}</div>}
    {!manager&&<div className="ic-alert"><ShieldCheck size={16}/> Supplier master changes, price records and SKU sourcing changes are restricted in this screen to owners and managers.</div>}
    <div className="ic-tabs">
      {["directory","sku","prices"].map(t=><button key={t} type="button" className={tab===t?"active":""} onClick={()=>setTab(t)}>{t==="directory"?"Vendor directory":t==="sku"?"SKU sourcing":"Price history"}</button>)}
    </div>

    {tab==="directory"&&<>
      <form className="ic-form" onSubmit={saveSupplier}>
        <div className="ic-form-heading"><div><h2><Plus size={18}/>{editing?"Edit supplier profile":"Add supplier"}</h2><p>Commercial, logistics, tax and contact details. Bank and e-wallet details are manager-controlled.</p></div><button type="button" className="ic-secondary" onClick={startNew}>New / Clear</button></div>
        <div className="ic-fields">
          <label>Supplier / trading name *<input required value={form.name} onChange={e=>setField("name",e.target.value)} placeholder="Supplier business name"/></label>
          <label>Registered business name<input value={form.registeredName} onChange={e=>setField("registeredName",e.target.value)}/></label>
          <label>Categories *<select multiple value={form.categories} onChange={e=>setField("categories",Array.from(e.target.selectedOptions,o=>o.value))}>{CATEGORIES.map(x=><option key={x}>{x}</option>)}</select></label>
          <label>Status<select value={form.status} onChange={e=>setField("status",e.target.value)}><option value="active">Active</option><option value="on_hold">On Hold</option><option value="inactive">Inactive / Blacklisted</option></select></label>
          <label>Sales representative<input value={form.contact} onChange={e=>setField("contact",e.target.value)} placeholder="Name"/></label>
          <label>Sales mobile<input value={form.phone} onChange={e=>setField("phone",e.target.value)} placeholder="+63…"/></label>
          <label>Sales email<input type="email" value={form.email} onChange={e=>setField("email",e.target.value)}/></label>
          <label>Preferred order channel<select value={form.orderChannel} onChange={e=>setField("orderChannel",e.target.value)}>{CHANNELS.map(x=><option key={x}>{x}</option>)}</select></label>
          <label>Messenger<input value={form.messenger} onChange={e=>setField("messenger",e.target.value)}/></label>
          <label>Viber<input value={form.viber} onChange={e=>setField("viber",e.target.value)}/></label>
          <label>WhatsApp<input value={form.whatsapp} onChange={e=>setField("whatsapp",e.target.value)}/></label>
          <label>Accounts / billing contact<input value={form.billingContact} onChange={e=>setField("billingContact",e.target.value)}/></label>
          <label>Billing phone<input value={form.billingPhone} onChange={e=>setField("billingPhone",e.target.value)}/></label>
          <label>Billing email<input type="email" value={form.billingEmail} onChange={e=>setField("billingEmail",e.target.value)}/></label>
          <label>Warehouse / pickup address<input value={form.address} onChange={e=>setField("address",e.target.value)}/></label>
          <label>Pickup notes<input value={form.pickupNotes} onChange={e=>setField("pickupNotes",e.target.value)}/></label>
          <label>Order cutoff time<input type="time" value={form.cutoff} onChange={e=>setField("cutoff",e.target.value)}/></label>
          <label>Average lead time (days)<input type="number" min="0" step="0.5" value={form.leadTimeDays} onChange={e=>setField("leadTimeDays",e.target.value)}/></label>
          <label className="ic-wide">Delivery days <div className="ic-check-row">{DAYS.map(d=><label key={d}><input type="checkbox" checked={form.deliveryDays.includes(d)} onChange={()=>toggleArray("deliveryDays",d)}/>{d}</label>)}</div></label>
          <label>Payment terms<select value={form.terms} onChange={e=>setField("terms",e.target.value)}>{TERMS.map(x=><option key={x}>{x}</option>)}</select></label>
          <label>Minimum order value (₱)<input type="number" min="0" step="0.01" value={form.moq} onChange={e=>setField("moq",e.target.value)}/></label>
          <label>Free delivery threshold (₱)<input type="number" min="0" step="0.01" value={form.freeDeliveryThreshold} onChange={e=>setField("freeDeliveryThreshold",e.target.value)}/></label>
          <label>Delivery fee below threshold (₱)<input type="number" min="0" step="0.01" value={form.deliveryFee} onChange={e=>setField("deliveryFee",e.target.value)}/></label>
          <label>TIN<input value={form.tin} onChange={e=>setField("tin",e.target.value)}/></label>
          <label>VAT status<select value={form.vatStatus} onChange={e=>setField("vatStatus",e.target.value)}><option value="vat_registered">VAT-Registered</option><option value="non_vat">Non-VAT</option></select></label>
          <label>Official invoice prefix<input value={form.invoicePrefix} onChange={e=>setField("invoicePrefix",e.target.value)}/></label>
          <label>Payout type<select value={form.payoutType} onChange={e=>setField("payoutType",e.target.value)}><option value="">Not set</option><option>GCash</option><option>Maya</option><option>Bank</option></select></label>
          <label>Payout account name<input value={form.payoutName} onChange={e=>setField("payoutName",e.target.value)}/></label>
          <label className="ic-wide">Payout account / wallet details<input type="password" autoComplete="off" value={form.payoutDetails} onChange={e=>setField("payoutDetails",e.target.value)} placeholder="Enter only verified settlement details"/></label>
          <label className="ic-wide">Notes<textarea rows="2" value={form.notes} onChange={e=>setField("notes",e.target.value)}/></label>
        </div>
        <div className="ic-form-actions"><button className="ic-primary" disabled={busy||!manager}><Save size={16}/>{busy?"Saving…":editing?"Update supplier":"Create supplier"}</button></div>
      </form>
      <div className="ic-list-panel"><div className="ic-list-heading"><div><h2><Truck size={18}/> Vendor directory</h2><p>{suppliers.length} suppliers · inactive records retained</p></div><input placeholder="Search suppliers…" value={query} onChange={e=>setQuery(e.target.value)}/></div>
        {!filtered.length?<p className="ic-empty">No suppliers found.</p>:<div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Supplier</th><th>Categories</th><th>Contact / channel</th><th>Lead / delivery</th><th>Terms / MOQ</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {filtered.map(s=><tr key={s.id}><td><strong>{s.name}</strong><small>{s.registeredName||""}</small></td><td>{(s.categories||[]).join(", ")||"—"}</td><td>{s.contact||"—"}<small>{s.phone||s.email||""} · {s.orderChannel||"—"}</small></td><td>{s.leadTimeDays??"—"} days<small>{(s.deliveryDays||[]).join(", ")} · cutoff {s.cutoff||"—"}</small></td><td>{s.terms||"—"}<small>MOQ {s.moq==null?"—":money(s.moq)}</small></td><td><span className={"ic-status "+((s.status||"active")==="active"?"active":"inactive")}>{s.status||"active"}</span></td><td><button type="button" className="ic-secondary" onClick={()=>editSupplier(s)}>Edit</button> <button type="button" className="ic-secondary" onClick={()=>changeStatus(s,s.status==="active"?"on_hold":"active")}>{s.status==="active"?"Hold":"Activate"}</button><button type="button" className="ic-secondary" onClick={()=>{setSelected(s.id);setTab("prices");}}>Prices</button></td></tr>)}
        </tbody></table></div>}
      </div>
    </>}

    {tab==="sku"&&<div className="ic-form"><div className="ic-form-heading"><div><h2>Primary & backup supplier mapping</h2><p>Link every raw SKU to a primary vendor and alternative sources.</p></div></div>
      <form onSubmit={saveSkuMapping}><div className="ic-fields">
        <label>Inventory SKU<select required value={skuId} onChange={e=>{setSkuId(e.target.value);const x=items.find(i=>i.id===e.target.value);setPrimaryId(x?.primarySupplierId||"");setBackupIds(x?.backupSupplierIds||[]);}}><option value="">Select SKU</option>{items.map(x=><option key={x.id} value={x.id}>{x.name} · {x.unit||"unit"}</option>)}</select></label>
        <label>Primary supplier<select value={primaryId} onChange={e=>setPrimaryId(e.target.value)}><option value="">Not assigned</option>{activeSuppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="ic-wide">Backup suppliers <select multiple value={backupIds} onChange={e=>setBackupIds(Array.from(e.target.selectedOptions,o=>o.value))}>{activeSuppliers.filter(s=>s.id!==primaryId).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      </div><div className="ic-form-actions"><button className="ic-primary" disabled={!manager||busy||!skuId}>Save SKU sourcing</button></div></form>
      <div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>SKU</th><th>Primary</th><th>Backups</th><th>Lead time</th></tr></thead><tbody>{items.map(i=><tr key={i.id}><td>{i.name}</td><td>{suppliers.find(s=>s.id===i.primarySupplierId)?.name||"—"}</td><td>{(i.backupSupplierIds||[]).map(id=>suppliers.find(s=>s.id===id)?.name||id).join(", ")||"—"}</td><td>{suppliers.find(s=>s.id===i.primarySupplierId)?.leadTimeDays??i.leadTimeDays??"—"} days</td></tr>)}</tbody></table></div>
    </div>}

    {tab==="prices"&&<><div className="ic-form"><div className="ic-form-heading"><div><h2><History size={18}/> Append supplier price</h2><p>Historical prices are never overwritten. Pack prices normalize to the SKU base unit.</p></div></div>
      <form onSubmit={savePrice}><div className="ic-fields">
        <label>Supplier<select required value={priceForm.supplierId} onChange={e=>setPriceForm(v=>({...v,supplierId:e.target.value}))}><option value="">Select supplier</option>{suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Inventory SKU<select required value={priceForm.itemId} onChange={e=>setPriceForm(v=>({...v,itemId:e.target.value}))}><option value="">Select SKU</option>{items.map(i=><option key={i.id} value={i.id}>{i.name} ({i.baseUnit||i.unit||"unit"})</option>)}</select></label>
        <label>Purchase pack / unit<input required value={priceForm.purchaseUnit} onChange={e=>setPriceForm(v=>({...v,purchaseUnit:e.target.value}))} placeholder="e.g. 10 kg carton"/></label>
        <label>Base units per pack<input required type="number" min="0.000001" step="any" value={priceForm.purchaseToBase} onChange={e=>setPriceForm(v=>({...v,purchaseToBase:e.target.value}))}/></label>
        <label>Pack price (₱)<input required type="number" min="0" step="0.01" value={priceForm.unitPrice} onChange={e=>setPriceForm(v=>({...v,unitPrice:e.target.value}))}/></label>
        <label>Effective date<input required type="date" value={priceForm.effectiveDate} onChange={e=>setPriceForm(v=>({...v,effectiveDate:e.target.value}))}/></label>
        <label className="ic-wide">Source / PO / GRN reference<input value={priceForm.source} onChange={e=>setPriceForm(v=>({...v,source:e.target.value}))}/></label>
      </div>{priceForm.unitPrice&&<p className="ic-hint">Normalized price: {money(Number(priceForm.unitPrice)/Math.max(Number(priceForm.purchaseToBase)||1,0.000001))} per base unit</p>}
      <div className="ic-form-actions"><button className="ic-primary" disabled={!manager||busy}>Append price record</button></div></form>
    </div>
    <div className="ic-list-panel"><div className="ic-list-heading"><div><h2>Supplier price ledger</h2><p>Select a supplier to inspect its price history.</p></div><select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Select supplier</option>{suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      {selectedSupplier&&<><div className="ic-fields"><label>Filter SKU<select value={skuId} onChange={e=>setSkuId(e.target.value)}><option value="">All SKUs</option>{items.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label><div><strong>Latest normalized price</strong><p>{latestPrice==null?"—":money(latestPrice)+" / base unit"}</p></div><div><strong>Change vs previous</strong><p>{variance==null?"—":variance.toFixed(1)+"%"}</p></div></div>
      {!priceTrend.length?<p className="ic-empty">No price records yet.</p>:<div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Effective</th><th>SKU</th><th>Pack</th><th>Pack price</th><th>₱ / base unit</th><th>Source</th></tr></thead><tbody>{priceTrend.map(p=><tr key={p.id}><td>{p.effectiveDate}</td><td>{p.inventorySkuName}</td><td>{p.purchaseUnit} ({p.purchaseToBase} {p.baseUnit})</td><td>{money(p.unitPrice)}</td><td>{money(p.pricePerBaseUnit)}</td><td>{p.source||"—"}</td></tr>)}</tbody></table></div>}</>}
    </div></>}
  </section>;
}
