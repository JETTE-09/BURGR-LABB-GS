import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc
} from "firebase/firestore";
import { ClipboardList, RefreshCw, Search, Package, ArrowDownUp, ShieldCheck } from "lucide-react";
import { getInventoryAlerts } from "../services/inventoryAlerts";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toFixed(2);
const zones = ["Walk-in Freezer", "Chiller", "Prep Table", "Dry Shelf", "Main Kitchen / Prep", "Front Counter / Bar"];
const baseUnits = ["pcs", "g", "ml", "bottle", "pack", "tray", "kg", "L"];
const toBase = (qty, factor) => Number(qty) * Number(factor || 1);
const displayQty = (qty, unit) => {
  if (unit === "g" && qty >= 1000) return (qty / 1000).toFixed(2).replace(/\\.?0+$/, "") + " kg";
  if (unit === "ml" && qty >= 1000) return (qty / 1000).toFixed(2).replace(/\\.?0+$/, "") + " L";
  return Number(qty).toLocaleString(undefined, { maximumFractionDigits: 3 }) + " " + (unit || "unit");
};

export default function StockControl() {
  const [products, setProducts] = useState([]);
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState("adjust");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [query, setQuery] = useState("");
  const [movements, setMovements] = useState([]);
  const [counts, setCounts] = useState([]);
  const [role, setRole] = useState("");
  const [tab, setTab] = useState("levels");
  const [config, setConfig] = useState({ zone: zones[0], baseUnit: "pcs", countUnit: "pcs", countToBase: "1", purchaseUnit: "pack", purchaseToBase: "1", parWeekday: "", parWeekend: "", reorderPoint: "", safetyStock: "", leadTimeDays: "1", unitCost: "" });
  const [transfer, setTransfer] = useState({ itemId: "", qty: "", from: zones[0], to: zones[1], reason: "" });
  const [countInputs, setCountInputs] = useState({});
  const [countZone, setCountZone] = useState("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const manager = ["owner","manager"].includes(role);

  useEffect(() => onSnapshot(collection(db, "stores", STORE, "inventory"), snap => {
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (a.zone || zones[0]).localeCompare(b.zone || zones[0]) || (a.name || "").localeCompare(b.name || ""));
    setProducts(rows); setLoading(false);
    if (!selected && rows.length) setSelected(rows[0].id);
  }, err => { setError("Could not load inventory: " + err.message); setLoading(false); }), []);

  useEffect(() => onSnapshot(doc(db, "stores", STORE, "members", auth.currentUser?.uid || "_"), snap => setRole(snap.exists() ? snap.data().role || "" : ""), () => setRole("")), []);
  useEffect(() => {
    if (!manager) { setCounts([]); return; }
    return onSnapshot(
      collection(db, "stores", STORE, "stocktakes"),
      snap => setCounts(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      err => setError("Stocktake access error: " + err.message)
    );
  }, [manager]);
  useEffect(() => {
    if (!selected) { setMovements([]); return; }
    return onSnapshot(collection(db, "stores", STORE, "inventory", selected, "movements"), snap => setMovements(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0))), err=>setError("Movement history error: "+err.message));
  }, [selected]);

  const product = products.find(p => p.id === selected);
  const filtered = useMemo(() => products.filter(p => [p.name,p.sku,p.category].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase()))), [products,query]);
  const counted = products.filter(p => typeof p.stockOnHand === "number");
  const lowStock = getInventoryAlerts(products);
  const pendingCounts = counts.filter(c=>c.status==="pending");

  useEffect(() => {
    if (!product) return;
    setConfig({
      zone: product.zone || zones[0], baseUnit: product.baseUnit || product.unit || "pcs",
      countUnit: product.countUnit || product.unit || "pcs", countToBase: String(product.countToBase ?? 1),
      purchaseUnit: product.purchaseUnit || "pack", purchaseToBase: String(product.purchaseToBase ?? 1),
      parWeekday: product.parWeekday == null ? "" : String(product.parWeekday),
      parWeekend: product.parWeekend == null ? "" : String(product.parWeekend),
      reorderPoint: product.reorderPoint == null ? String(product.reorderLevel ?? "") : String(product.reorderPoint),
      safetyStock: product.safetyStock == null ? "" : String(product.safetyStock),
      leadTimeDays: String(product.leadTimeDays ?? 1), unitCost: product.costPrice == null ? "" : String(product.costPrice)
    });
  }, [selected, product?.updatedAt]);

  async function saveSettings(e) {
    e.preventDefault(); setError(""); setMessage("");
    const factor=Number(config.countToBase), purchaseFactor=Number(config.purchaseToBase);
    if (!product) return setError("Select an inventory item.");
    if (!Number.isFinite(factor)||factor<=0||!Number.isFinite(purchaseFactor)||purchaseFactor<=0) return setError("Unit conversion factors must be greater than zero.");
    const numeric=["parWeekday","parWeekend","reorderPoint","safetyStock","leadTimeDays","unitCost"];
    for (const key of numeric) if (config[key]!=="" && (!Number.isFinite(Number(config[key]))||Number(config[key])<0)) return setError("Par, reorder, lead-time and cost values must be zero or greater.");
    setBusy(true);
    try {
      await updateDoc(doc(db,"stores",STORE,"inventory",product.id), {
        zone:config.zone, baseUnit:config.baseUnit, unit:config.baseUnit,
        countUnit:config.countUnit, countToBase:factor, purchaseUnit:config.purchaseUnit, purchaseToBase:purchaseFactor,
        parWeekday:config.parWeekday===""?null:Number(config.parWeekday), parWeekend:config.parWeekend===""?null:Number(config.parWeekend),
        reorderPoint:config.reorderPoint===""?null:Number(config.reorderPoint), reorderLevel:config.reorderPoint===""?null:Number(config.reorderPoint),
        safetyStock:config.safetyStock===""?null:Number(config.safetyStock), leadTimeDays:Number(config.leadTimeDays||0),
        costPrice:config.unitCost===""?null:Number(config.unitCost), updatedAt:serverTimestamp(), updatedBy:auth.currentUser?.uid||null
      });
      setMessage("SKU settings saved. Conversion factors normalize count and purchase quantities to the base unit.");
    } catch(err) { setError("Could not save SKU settings: "+err.message); } finally { setBusy(false); }
  }

  async function saveMovement(e) {
    e.preventDefault(); setError(""); setMessage("");
    const entered=Number(quantity);
    if(!product) return setError("Select an inventory item.");
    if(quantity.trim()===""||!Number.isFinite(entered)||entered===0) return setError("Enter a non-zero quantity.");
    if(!reason.trim()) return setError("A reason is required.");
    const delta=toBase(entered, mode==="countUnit" ? product.countToBase : 1);
    setBusy(true);
    try {
      const itemRef=doc(db,"stores",STORE,"inventory",product.id);
      const movementRef=doc(collection(db,"stores",STORE,"inventory",product.id,"movements"));
      await runTransaction(db,async tx=>{
        const snap=await tx.get(itemRef); if(!snap.exists()) throw new Error("Item no longer exists.");
        const data=snap.data(), before=Number(data.stockOnHand||0), after=before+delta;
        if(after<0) throw new Error("Insufficient stock for this adjustment.");
        tx.update(itemRef,{stockOnHand:after,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null});
        tx.set(movementRef,{type:"adjustment",quantityBefore:before,quantityChange:delta,quantityAfter:after,enteredQuantity:entered,enteredUnit:mode==="countUnit"?(data.countUnit||data.unit||"unit"):(data.baseUnit||data.unit||"unit"),baseUnit:data.baseUnit||data.unit||"unit",reason:reason.trim(),actorUid:auth.currentUser?.uid||null,createdAt:serverTimestamp()});
      });
      setQuantity("");setReason("");setMessage("Adjustment posted to the stock movement ledger.");
    } catch(err){setError("Could not save adjustment: "+err.message);} finally{setBusy(false);}
  }

  async function submitBlindCount(e) {
    e.preventDefault(); setError(""); setMessage("");
    const rows=products.filter(p=>countZone==="all"||(p.zone||zones[0])===countZone).sort((a,b)=>zones.indexOf(a.zone||zones[0])-zones.indexOf(b.zone||zones[0]));
    if(!rows.length) return setError("There are no items in this zone.");
    const entries=rows.map(p=>({itemId:p.id,itemName:p.name||p.id,zone:p.zone||zones[0],countUnit:p.countUnit||p.unit||"unit",countToBase:Number(p.countToBase||1),physicalCount:countInputs[p.id]===""||countInputs[p.id]==null?null:Number(countInputs[p.id]),systemQty:Number(p.stockOnHand||0),baseUnit:p.baseUnit||p.unit||"unit",unitCost:Number(p.costPrice||0)}));
    if(entries.some(x=>x.physicalCount===null||!Number.isFinite(x.physicalCount)||x.physicalCount<0)) return setError("Enter a valid physical count for every item in the selected zone.");
    setBusy(true);
    try {
      const countRef=doc(collection(db,"stores",STORE,"stocktakes"));
      await runTransaction(db,async tx=>{
        const refs=entries.map(x=>doc(db,"stores",STORE,"inventory",x.itemId));
        const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
        const verified=entries.map((x,i)=>({...x,systemQty:Number(snaps[i].data()?.stockOnHand||0)}));
        tx.set(countRef,{status:"pending",blind:true,zone:countZone,rows:verified,submittedBy:auth.currentUser?.uid||null,createdAt:serverTimestamp(),submittedAt:serverTimestamp()});
      });
      setCountInputs({});setMessage("Blind count submitted. Expected balances are hidden from the counting screen until manager review.");
    } catch(err){setError("Could not submit count: "+err.message);} finally{setBusy(false);}
  }

  async function approveCount(count) {
    if(!manager) return;
    setBusy(true);setError("");setMessage("");
    try {
      await runTransaction(db,async tx=>{
        const countRef=doc(db,"stores",STORE,"stocktakes",count.id), snap=await tx.get(countRef);
        if(!snap.exists()||snap.data().status!=="pending") throw new Error("This count is no longer pending.");
        const rows=snap.data().rows||[];
        const refs=rows.map(x=>doc(db,"stores",STORE,"inventory",x.itemId));
        const itemSnaps=await Promise.all(refs.map(ref=>tx.get(ref)));
        const movementRefs=rows.map(x=>doc(collection(db,"stores",STORE,"inventory",x.itemId,"movements")));
        rows.forEach((row,i)=>{
          const before=Number(itemSnaps[i].data()?.stockOnHand||0);
          const physical=Number(row.physicalCount)*Number(row.countToBase||1);
          const delta=physical-before;
          if(delta!==0){
            tx.update(refs[i],{stockOnHand:physical,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null});
            tx.set(movementRefs[i],{type:"approved_stocktake",quantityBefore:before,quantityChange:delta,quantityAfter:physical,enteredQuantity:row.physicalCount,enteredUnit:row.countUnit,baseUnit:row.baseUnit,reason:"Approved blind stocktake "+count.id,stocktakeId:count.id,actorUid:auth.currentUser?.uid||null,managerApprovalUid:auth.currentUser?.uid||null,createdAt:serverTimestamp()});
          }
        });
        tx.update(countRef,{status:"approved",approvedBy:auth.currentUser?.uid||null,approvedAt:serverTimestamp()});
      });
      setMessage("Stocktake approved and variance movements posted.");
    } catch(err){setError("Could not approve stocktake: "+err.message);} finally{setBusy(false);}
  }

  async function requestRecount(count) {
    if(!manager) return;
    try { await updateDoc(doc(db,"stores",STORE,"stocktakes",count.id),{status:"recount_requested",recountRequestedBy:auth.currentUser?.uid||null,recountRequestedAt:serverTimestamp()});setMessage("Recount requested. Submit a new blind count after rechecking the shelves."); }
    catch(err){setError("Could not request recount: "+err.message);}
  }

  async function saveTransfer(e) {
    e.preventDefault();setError("");setMessage("");
    const qty=Number(transfer.qty), item=products.find(p=>p.id===transfer.itemId);
    if(!item||!Number.isFinite(qty)||qty<=0||transfer.from===transfer.to||!transfer.reason.trim()) return setError("Choose an item, valid quantity, different zones and a reason.");
    const amount=qty*Number(item.countToBase||1);
    setBusy(true);
    try {
      const itemRef=doc(db,"stores",STORE,"inventory",item.id);
      const fromRef=doc(collection(db,"stores",STORE,"inventory",item.id,"movements"));
      const toRef=doc(collection(db,"stores",STORE,"inventory",item.id,"movements"));
      const transferRef=doc(collection(db,"stores",STORE,"stockTransfers"));
      await runTransaction(db,async tx=>{
        const snap=await tx.get(itemRef);if(!snap.exists())throw new Error("Item no longer exists.");
        const data=snap.data(), byZone={...(data.zoneBalances||{})};
        const source=Number(byZone[transfer.from]??(data.zone===transfer.from?data.stockOnHand:0));
        if(source<amount)throw new Error("The source zone does not have enough stock.");
        byZone[transfer.from]=source-amount;byZone[transfer.to]=Number(byZone[transfer.to]||0)+amount;
        const before=Number(data.stockOnHand||0);
        tx.update(itemRef,{zoneBalances:byZone,zone:transfer.from===data.zone?data.zone:transfer.to,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null});
        tx.set(fromRef,{type:"transfer_out",quantityBefore:source,quantityChange:-amount,quantityAfter:source-amount,zone:transfer.from,transferId:transferRef.id,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid||null,createdAt:serverTimestamp()});
        tx.set(toRef,{type:"transfer_in",quantityBefore:Number(byZone[transfer.to])-amount,quantityChange:amount,quantityAfter:byZone[transfer.to],zone:transfer.to,transferId:transferRef.id,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid||null,createdAt:serverTimestamp()});
        tx.set(transferRef,{itemId:item.id,itemName:item.name,quantity:amount,baseUnit:data.baseUnit||data.unit||"unit",from:transfer.from,to:transfer.to,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid||null,createdAt:serverTimestamp()});
      });
      setTransfer({...transfer,qty:"",reason:""});setMessage("Transfer recorded with linked outgoing and incoming ledger entries. Total on-hand is unchanged.");
    } catch(err){setError("Could not transfer stock: "+err.message);} finally{setBusy(false);}
  }

  return <section className="ic-workspace">
    <div className="ic-heading"><div><div className="eyebrow">INVENTORY OPERATIONS</div><h1>Inventory & Stocktakes</h1><p className="lead">Live balances, immutable movement history, zone transfers and blind physical counts.</p></div></div>
    <div className="ic-summary">
      <div><Package/><span>SKUs counted</span><strong>{counted.length} / {products.length}</strong></div>
      <div><span>Low stock</span><strong>{lowStock.length}</strong></div>
      <div><span>Pending approvals</span><strong>{pendingCounts.length}</strong></div>
      <div><span>Not yet counted</span><strong>{products.length-counted.length}</strong></div>
    </div>
    {error&&<div className="ic-alert error">{error}</div>}{message&&<div className="ic-alert success">{message}</div>}
    <div className="catalog-tabs">
      {[["levels","Stock levels"],["settings","SKU & UoM"],["count","Blind stocktake"],["transfers","Transfers"],["review","Manager review"]].map(([id,label])=><button type="button" key={id} className={tab===id?"active":""} onClick={()=>setTab(id)}>{label}</button>)}
    </div>
    {tab==="levels"&&<div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2>Stock by SKU and zone</h2><p>On-hand is the current physical balance; committed and on-order populate when order reservation and PO receiving are connected.</p></div><div className="ic-search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search inventory…"/></div></div>
      {loading?<p className="ic-empty">Loading stock…</p>:<div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>SKU / item</th><th>Zone</th><th>On-hand</th><th>Committed</th><th>On-order</th><th>Par / ROP</th><th>Status</th></tr></thead><tbody>{filtered.map(p=>{const known=typeof p.stockOnHand==="number",low=known&&getInventoryAlerts([p]).length>0;return <tr key={p.id} onClick={()=>{setSelected(p.id);setTab("settings");}}><td><strong>{p.name}</strong><small className="sc-sub">{p.sku||p.id}</small></td><td>{p.zone||zones[0]}</td><td>{known?displayQty(p.stockOnHand,p.baseUnit||p.unit):"Not counted"}</td><td>{displayQty(p.committedQty||0,p.baseUnit||p.unit)}</td><td>{displayQty(p.onOrderQty||0,p.baseUnit||p.unit)}</td><td>{p.parWeekday??"—"} / {p.reorderPoint??p.reorderLevel??"—"}</td><td><span className={`ic-status ${!known||low?"inactive":"active"}`}>{!known?"Uncounted":low?"Reorder":"In stock"}</span></td></tr>})}</tbody></table></div>}
    </div>}
    {tab==="settings"&&<div className="sc-columns">
      <div className="ic-list-panel"><h2>SKU settings</h2><label className="sc-label">Inventory item<select value={selected} onChange={e=>setSelected(e.target.value)}>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      {product&&<form className="ic-form" onSubmit={saveSettings}><div className="catalog-form-grid">
        <label>Storage zone<select value={config.zone} onChange={e=>setConfig({...config,zone:e.target.value})}>{zones.map(z=><option key={z}>{z}</option>)}</select></label>
        <label>Base / recipe unit<select value={config.baseUnit} onChange={e=>setConfig({...config,baseUnit:e.target.value})}>{baseUnits.map(u=><option key={u}>{u}</option>)}</select></label>
        <label>Count / storage unit<select value={config.countUnit} onChange={e=>setConfig({...config,countUnit:e.target.value})}>{baseUnits.map(u=><option key={u}>{u}</option>)}</select></label>
        <label>1 count unit = base units<input type="number" min="0.000001" step="any" value={config.countToBase} onChange={e=>setConfig({...config,countToBase:e.target.value})}/></label>
        <label>Purchase unit<input value={config.purchaseUnit} onChange={e=>setConfig({...config,purchaseUnit:e.target.value})}/></label>
        <label>1 purchase unit = base units<input type="number" min="0.000001" step="any" value={config.purchaseToBase} onChange={e=>setConfig({...config,purchaseToBase:e.target.value})}/></label>
        <label>Weekday par (base units)<input type="number" min="0" step="any" value={config.parWeekday} onChange={e=>setConfig({...config,parWeekday:e.target.value})}/></label>
        <label>Weekend / holiday par<input type="number" min="0" step="any" value={config.parWeekend} onChange={e=>setConfig({...config,parWeekend:e.target.value})}/></label>
        <label>Reorder point<input type="number" min="0" step="any" value={config.reorderPoint} onChange={e=>setConfig({...config,reorderPoint:e.target.value})}/></label>
        <label>Safety buffer<input type="number" min="0" step="any" value={config.safetyStock} onChange={e=>setConfig({...config,safetyStock:e.target.value})}/></label>
        <label>Supplier lead time (days)<input type="number" min="0" step="1" value={config.leadTimeDays} onChange={e=>setConfig({...config,leadTimeDays:e.target.value})}/></label>
        <label>Cost per base unit (₱)<input type="number" min="0" step="any" value={config.unitCost} onChange={e=>setConfig({...config,unitCost:e.target.value})}/></label>
      </div><p className="ic-hint">Example: a pack of 24 buns uses base unit pcs and count conversion 24. Recipe deductions must use the base unit.</p><button className="ic-primary" disabled={busy}><RefreshCw size={16}/>{busy?"Saving…":"Save SKU settings"}</button></form>}</div>
      <div className="ic-list-panel"><h2>Movement ledger</h2><p>{product?.name||"Select a SKU"} · append-only movement entries</p>{movements.length?movements.map(m=><div className="sc-movement" key={m.id}><div><strong>{m.type||"Movement"}</strong><p>{m.reason||"—"}</p><small>{m.createdAt?.toDate?m.createdAt.toDate().toLocaleString():"Timestamp pending"} · {m.actorUid||"System"}</small></div><div className="sc-movement-value"><strong>{m.quantityAfter??"—"}</strong><small>{m.quantityChange==null?"Opening":`${m.quantityChange>0?"+":""}${m.quantityChange} ${m.baseUnit||""}`}</small></div></div>):<p className="ic-empty">No movements recorded.</p>}</div>
    </div>}
    {tab==="count"&&<div className="ic-list-panel"><h2><ClipboardList size={18}/> Blind physical stock count</h2><p>Staff see item, zone and count unit only. System balances are not displayed on this form. Count order follows the physical walk path.</p><form onSubmit={submitBlindCount}><label className="sc-label">Count zone<select value={countZone} onChange={e=>setCountZone(e.target.value)}><option value="all">All zones · shelf-to-sheet</option>{zones.map(z=><option key={z}>{z}</option>)}</select></label><div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Item</th><th>Zone</th><th>Count unit</th><th>Physical count</th></tr></thead><tbody>{products.filter(p=>countZone==="all"||(p.zone||zones[0])===countZone).sort((a,b)=>zones.indexOf(a.zone||zones[0])-zones.indexOf(b.zone||zones[0])).map(p=><tr key={p.id}><td>{p.name}</td><td>{p.zone||zones[0]}</td><td>{p.countUnit||p.unit||"unit"}</td><td><input aria-label={`Physical count for ${p.name}`} type="number" min="0" step="any" value={countInputs[p.id]??""} onChange={e=>setCountInputs({...countInputs,[p.id]:e.target.value})}/></td></tr>)}</tbody></table></div><button className="ic-primary" disabled={busy||!products.length}>{busy?"Submitting…":"Submit blind count"}</button></form></div>}
    {tab==="transfers"&&<div className="ic-list-panel"><h2><ArrowDownUp size={18}/> Internal stock transfer</h2><p>Transfers create linked out/in ledger entries and preserve total on-hand quantity.</p><form className="ic-form" onSubmit={saveTransfer}><div className="catalog-form-grid">
      <label>Inventory item<select value={transfer.itemId} onChange={e=>setTransfer({...transfer,itemId:e.target.value})}><option value="">Select SKU</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Quantity ({products.find(p=>p.id===transfer.itemId)?.countUnit||"count unit"})<input type="number" min="0.0001" step="any" value={transfer.qty} onChange={e=>setTransfer({...transfer,qty:e.target.value})}/></label>
      <label>From zone<select value={transfer.from} onChange={e=>setTransfer({...transfer,from:e.target.value})}>{zones.map(z=><option key={z}>{z}</option>)}</select></label>
      <label>To zone<select value={transfer.to} onChange={e=>setTransfer({...transfer,to:e.target.value})}>{zones.map(z=><option key={z}>{z}</option>)}</select></label>
      <label className="catalog-span">Reason<input value={transfer.reason} onChange={e=>setTransfer({...transfer,reason:e.target.value})} placeholder="Shift replenishment / kitchen restock"/></label>
    </div><button className="ic-primary" disabled={busy}>{busy?"Transferring…":"Post transfer"}</button></form></div>}
    {tab==="review"&&<div className="ic-list-panel"><h2><ShieldCheck size={18}/> Manager variance review</h2>{!manager?<p className="ic-empty">Manager or owner access is required to view expected quantities and approve variances.</p>:!counts.length?<p className="ic-empty">No submitted stocktakes.</p>:counts.map(c=><div className="sc-movement" key={c.id}><div><strong>{c.zone==="all"?"Full store":c.zone} · {c.status}</strong><p>Submitted by {c.submittedBy||"—"} · {c.submittedAt?.toDate?c.submittedAt.toDate().toLocaleString():"Timestamp pending"}</p>{(c.rows||[]).map(row=>{const physical=Number(row.physicalCount)*Number(row.countToBase||1),variance=physical-Number(row.systemQty||0);return <small key={row.itemId}>{row.itemName}: system {displayQty(row.systemQty,row.baseUnit)} · physical {displayQty(physical,row.baseUnit)} · variance {variance>0?"+":""}{displayQty(variance,row.baseUnit)} · {money(Math.abs(variance)*Number(row.unitCost||0))} variance value</small>})}</div>{c.status==="pending"&&<div className="ic-actions"><button type="button" className="ic-secondary" onClick={()=>requestRecount(c)}>Request recount</button><button type="button" className="ic-primary" onClick={()=>approveCount(c)} disabled={busy}>Approve & post</button></div>}</div>)}</div>}
  </section>;
}
