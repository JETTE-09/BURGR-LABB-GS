import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { STORE_ID } from "../config/store";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from "firebase/firestore";
import { ArrowDownUp, Boxes, ClipboardCheck, Download, Filter, Package, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Truck, Warehouse } from "lucide-react";
import { getInventoryAlerts } from "../services/inventoryAlerts";
import { buildAuditRecord } from "../services/auditRecords.js";
import "./inventory-stocktakes-command-center.css";

const STORE = STORE_ID;
const ZONES = ["Walk-in Freezer", "Chiller", "Dry Shelf", "Prep Table", "Main Kitchen / Prep", "Front Counter / Bar", "Packaging Rack"];
const TABS = [
  ["stock", "Stock on Hand"], ["counts", "Stocktakes / Counts"], ["movements", "Stock Movements Ledger"],
  ["par", "Par & Reorder Rules"], ["lots", "Lot & Expiry (FEFO)"]
];
const money = value => "₱" + Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (value, unit) => Number(value || 0).toLocaleString("en-PH", { maximumFractionDigits: 3 }) + " " + (unit || "unit");
const dateLabel = value => value?.toDate ? value.toDate().toLocaleString() : "—";
const rowZone = item => item.zone || "Unassigned";
const costOf = item => item.costPrice == null || item.costPrice === "" ? null : (Number.isFinite(Number(item.costPrice)) ? Number(item.costPrice) : null);

export default function InventoryStocktakesCommandCenter() {
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [tab, setTab] = useState("stock");
  const [location, setLocation] = useState("all");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [role, setRole] = useState("");
  const [counts, setCounts] = useState([]);
  const [movements, setMovements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [countMode, setCountMode] = useState("Full Count");
  const [countZone, setCountZone] = useState("all");
  const [countCategory, setCountCategory] = useState("all");
  const [countInputs, setCountInputs] = useState({});
  const [countNotes, setCountNotes] = useState({});
  const [adjustment, setAdjustment] = useState({ quantity: "", reason: "" });
  const [settings, setSettings] = useState({ zone: "", countUnit: "pcs", countToBase: "1", purchaseUnit: "pack", purchaseToBase: "1", reorderPoint: "", parWeekday: "", parWeekend: "", safetyStock: "", leadTimeDays: "1" });
  const [transfer, setTransfer] = useState({ itemId: "", quantity: "", from: ZONES[0], to: ZONES[1], reason: "" });

  const manager = ["owner", "manager"].includes(role);
  useEffect(() => onSnapshot(collection(db, "stores", STORE, "inventory"), snap => {
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => rowZone(a).localeCompare(rowZone(b)) || String(a.name || "").localeCompare(String(b.name || "")));
    setItems(rows); setLoading(false);
    setSelectedId(current => current && rows.some(x => x.id === current) ? current : (rows[0]?.id || ""));
  }, err => { setError("Inventory could not be loaded: " + err.message); setLoading(false); }), []);
  useEffect(() => onSnapshot(doc(db, "stores", STORE, "members", auth.currentUser?.uid || "_"), snap => setRole(snap.exists() ? snap.data().role || "" : ""), err => setError("Staff profile access: " + err.message)), []);
  useEffect(() => {
    if (!manager) { setCounts([]); return; }
    return onSnapshot(collection(db, "stores", STORE, "stocktakes"), snap => setCounts(snap.docs.map(d => ({ id:d.id, ...d.data() })).sort((a,b)=>(b.createdAt?.seconds || 0)-(a.createdAt?.seconds || 0))), err => setError("Stocktake review access: " + err.message));
  }, [manager]);
  useEffect(() => {
    if (!selectedId) { setMovements([]); return; }
    return onSnapshot(collection(db, "stores", STORE, "inventory", selectedId, "movements"), snap => setMovements(snap.docs.map(d => ({ id:d.id, ...d.data() })).sort((a,b)=>(b.createdAt?.seconds || 0)-(a.createdAt?.seconds || 0))), err => setError("Movement history access: " + err.message));
  }, [selectedId]);

  const selected = items.find(x => x.id === selectedId) || null;
  useEffect(() => {
    if (!selected) return;
    setSettings({
      zone: selected.zone || ZONES[0], countUnit: selected.countUnit || selected.unit || "pcs",
      countToBase: String(selected.countToBase ?? 1), purchaseUnit: selected.purchaseUnit || "pack",
      purchaseToBase: String(selected.purchaseToBase ?? 1), reorderPoint: String(selected.reorderPoint ?? selected.reorderLevel ?? ""),
      parWeekday: String(selected.parWeekday ?? ""), parWeekend: String(selected.parWeekend ?? ""),
      safetyStock: String(selected.safetyStock ?? ""), leadTimeDays: String(selected.leadTimeDays ?? 1)
    });
  }, [selectedId, selected?.updatedAt]);

  const visibleItems = useMemo(() => items.filter(item => {
    const search = [item.name, item.sku, item.id, item.supplierName, item.supplierId].some(v => String(v || "").toLowerCase().includes(query.toLowerCase()));
    const zone = location === "all" || rowZone(item) === location;
    const low = getInventoryAlerts([item]).length > 0;
    const status = filter === "all" || (filter === "low" && low) || (filter === "out" && Number(item.stockOnHand || 0) <= 0) || (filter === "inactive" && item.active === false) || (filter === "variance" && item.varianceFlag === true) || (filter === "expiry" && ((item.lots || item.batches || []).some(l => l.expiryDate)));
    return search && zone && status;
  }), [items, query, location, filter]);
  const known = items.filter(x => typeof x.stockOnHand === "number");
  const lowCount = items.filter(x => getInventoryAlerts([x]).length > 0).length;
  const outCount = items.filter(x => Number(x.stockOnHand || 0) <= 0 && x.active !== false).length;
  const valuation = items.reduce((sum, x) => sum + Number(x.stockOnHand || 0) * Number(costOf(x) ?? 0), 0);
  const pending = counts.filter(x => x.status === "pending");
  const varianceTotal = counts.filter(x => x.status === "approved").slice(0,1).flatMap(x => x.rows || []).reduce((sum, row) => sum + (Number(row.physicalCount || 0) * Number(row.countToBase || 1) - Number(row.systemQty || 0)) * Number(row.unitCost || 0), 0);
  const lotRows = items.flatMap(item => (Array.isArray(item.lots) ? item.lots : Array.isArray(item.batches) ? item.batches : []).map(lot => ({ ...lot, itemName: item.name, itemId: item.id, unit: item.baseUnit || item.unit })));

  async function savePar(e) {
    e.preventDefault(); if (!selected) return;
    const factor = Number(settings.countToBase), purchaseFactor = Number(settings.purchaseToBase);
    if (!(factor > 0) || !(purchaseFactor > 0)) return setError("Unit conversion factors must be greater than zero.");
    for (const key of ["reorderPoint","parWeekday","parWeekend","safetyStock","leadTimeDays"]) if (settings[key] !== "" && (!Number.isFinite(Number(settings[key])) || Number(settings[key]) < 0)) return setError("Par and lead-time values must be zero or greater.");
    setBusy(true); setError(""); setNotice("");
    try {
      await updateDoc(doc(db,"stores",STORE,"inventory",selected.id), {
        zone: settings.zone, countUnit: settings.countUnit, countToBase: factor,
        purchaseUnit: settings.purchaseUnit, purchaseToBase: purchaseFactor,
        reorderPoint: settings.reorderPoint === "" ? null : Number(settings.reorderPoint),
        reorderLevel: settings.reorderPoint === "" ? null : Number(settings.reorderPoint),
        parWeekday: settings.parWeekday === "" ? null : Number(settings.parWeekday),
        parWeekend: settings.parWeekend === "" ? null : Number(settings.parWeekend),
        safetyStock: settings.safetyStock === "" ? null : Number(settings.safetyStock),
        leadTimeDays: Number(settings.leadTimeDays || 0),
        updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || null
      });
      setNotice("Storage, unit conversion and reorder settings saved.");
    } catch (err) { setError("Could not save settings: " + err.message); } finally { setBusy(false); }
  }

  async function postAdjustment(e) {
    e.preventDefault();
    if (!manager) return setError("Manager or owner access is required for stock adjustments.");
    const amount = Number(adjustment.quantity);
    if (!selected || !Number.isFinite(amount) || amount === 0 || !adjustment.reason.trim()) return setError("Enter a non-zero quantity and a reason.");
    setBusy(true); setError(""); setNotice("");
    try {
      const itemRef = doc(db,"stores",STORE,"inventory",selected.id);
      const movementRef = doc(collection(db,"stores",STORE,"inventory",selected.id,"movements"));
      const auditRef = doc(collection(db,"stores",STORE,"auditLogs"));
      await runTransaction(db, async tx => {
        const snap = await tx.get(itemRef); if (!snap.exists()) throw new Error("SKU no longer exists.");
        const data = snap.data(), before = Number(data.stockOnHand), after = before + amount;
        if (!Number.isFinite(before) || before < 0) throw new Error("SKU has no verified non-negative stock balance.");
        if (after < 0) throw new Error("Adjustment would create a negative stock balance.");
        tx.update(itemRef,{stockOnHand:after,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid || null});
        tx.set(movementRef,{type:"adjustment",quantityBefore:before,quantityChange:amount,quantityAfter:after,baseUnit:data.baseUnit || data.unit || "unit",reason:adjustment.reason.trim(),actorUid:auth.currentUser?.uid || null,createdAt:serverTimestamp()});
        tx.set(auditRef,buildAuditRecord({entityType:"inventory",entityId:selected.id,action:"stock_adjustment_posted",actorUid:auth.currentUser?.uid || null,oldValue:{stockOnHand:before},newValue:{stockOnHand:after,quantityChange:amount,reason:adjustment.reason.trim(),movementId:movementRef.id},details:{movementId:movementRef.id,reason:adjustment.reason.trim()},sourceModule:"inventory",createdAt:serverTimestamp()}));
      });
      setAdjustment({quantity:"",reason:""}); setNotice("Adjustment posted as a new stock movement.");
    } catch(err) { setError("Adjustment failed: " + err.message); } finally { setBusy(false); }
  }

  async function submitCount(e) {
    e.preventDefault();
    const rows = items.filter(item => (countZone === "all" || rowZone(item) === countZone) && (countMode !== "Category Count" || countCategory === "all" || item.category === countCategory));
    if (!rows.length) return setError("There are no SKUs in this count scope.");
    const entries = rows.map(item => ({
      itemId:item.id, itemName:item.name || item.id, zone:rowZone(item),
      countUnit:item.countUnit || item.unit || "unit", countToBase:Number(item.countToBase || 1),
      physicalCount:countInputs[item.id] === "" || countInputs[item.id] == null ? null : Number(countInputs[item.id]),
      systemQty:Number(item.stockOnHand || 0), baseUnit:item.baseUnit || item.unit || "unit",
      unitCost:Number(item.costPrice || 0), note:String(countNotes[item.id] || "")
    }));
    if (entries.some(x => x.physicalCount === null || !Number.isFinite(x.physicalCount) || x.physicalCount < 0)) return setError("Enter a valid physical count for every SKU in this count sheet.");
    setBusy(true); setError(""); setNotice("");
    try {
      const countRef = doc(collection(db,"stores",STORE,"stocktakes"));
      await runTransaction(db, async tx => {
        const refs = entries.map(x => doc(db,"stores",STORE,"inventory",x.itemId));
        const snaps = await Promise.all(refs.map(ref => tx.get(ref)));
        const verified = entries.map((x,i) => ({...x,systemQty:Number(snaps[i].data()?.stockOnHand || 0)}));
        tx.set(countRef,{status:"pending",blind:true,countType:countMode,zone:countZone,rows:verified,submittedBy:auth.currentUser?.uid || null,createdAt:serverTimestamp(),submittedAt:serverTimestamp()});
      });
      setCountInputs({}); setCountNotes({}); setNotice("Blind count submitted. Expected balances remain hidden from the counting workflow pending manager review.");
      setTab("counts");
    } catch(err) { setError("Could not submit count: " + err.message); } finally { setBusy(false); }
  }

  async function approveCount(count) {
    if (!manager) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await runTransaction(db, async tx => {
        const countRef = doc(db,"stores",STORE,"stocktakes",count.id), snap = await tx.get(countRef);
        if (!snap.exists() || snap.data().status !== "pending") throw new Error("This count is no longer pending.");
        const rows = snap.data().rows || [];
        const refs = rows.map(row => doc(db,"stores",STORE,"inventory",row.itemId));
        const snaps = await Promise.all(refs.map(ref => tx.get(ref)));
        const movementRefs = rows.map(row => doc(collection(db,"stores",STORE,"inventory",row.itemId,"movements")));
        const auditRef = doc(collection(db,"stores",STORE,"auditLogs"));
        const varianceRows = rows.map((row,i) => {
          if (!snaps[i].exists()) throw new Error("A counted SKU no longer exists.");
          const before = Number(snaps[i].data().stockOnHand), factor = Number(row.countToBase || 1);
          const physical = Number(row.physicalCount) * factor;
          if (!Number.isFinite(before) || before < 0 || !Number.isFinite(physical) || physical < 0 || !Number.isFinite(factor) || factor <= 0) throw new Error("A stocktake row contains an invalid balance or unit conversion.");
          return {...row,before,physical,delta:physical-before};
        });
        varianceRows.forEach((row,i) => {
          if (row.delta !== 0) {
            tx.update(refs[i],{stockOnHand:row.physical,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid || null});
            tx.set(movementRefs[i],{type:"approved_stocktake",quantityBefore:row.before,quantityChange:row.delta,quantityAfter:row.physical,enteredQuantity:row.physicalCount,enteredUnit:row.countUnit,baseUnit:row.baseUnit,reason:"Approved stocktake " + count.id,stocktakeId:count.id,actorUid:auth.currentUser?.uid || null,managerApprovalUid:auth.currentUser?.uid || null,createdAt:serverTimestamp()});
          }
        });
        tx.update(countRef,{status:"approved",approvedBy:auth.currentUser?.uid || null,approvedAt:serverTimestamp()});
        tx.set(auditRef,buildAuditRecord({entityType:"stocktake",entityId:count.id,action:"stocktake_approved",actorUid:auth.currentUser?.uid || null,oldValue:{status:"pending"},newValue:{status:"approved",skuCount:rows.length,changedSkuCount:varianceRows.filter(row=>row.delta!==0).length},details:{stocktakeId:count.id},sourceModule:"inventory",createdAt:serverTimestamp()}));
      });
      setNotice("Stocktake approved; variance movements posted to the SKU ledgers.");
    } catch(err) { setError("Could not approve count: " + err.message); } finally { setBusy(false); }
  }

  async function saveTransfer(e) {
    e.preventDefault();
    const item = items.find(x => x.id === transfer.itemId), amount = Number(transfer.quantity) * Number(item?.countToBase || 1);
    if (!manager) return setError("Manager or owner access is required for transfers.");
    if (!item || !(amount > 0) || transfer.from === transfer.to || !transfer.reason.trim()) return setError("Choose a SKU, quantity, different zones and a reason.");
    setBusy(true); setError(""); setNotice("");
    try {
      const itemRef = doc(db,"stores",STORE,"inventory",item.id);
      const outgoing = doc(collection(db,"stores",STORE,"inventory",item.id,"movements"));
      const incoming = doc(collection(db,"stores",STORE,"inventory",item.id,"movements"));
      const transferRef = doc(collection(db,"stores",STORE,"stockTransfers"));
      await runTransaction(db, async tx => {
        const snap = await tx.get(itemRef); if (!snap.exists()) throw new Error("SKU no longer exists.");
        const data = snap.data(), balances = {...(data.zoneBalances || {})};
        const fromQty = Number(balances[transfer.from] ?? (data.zone === transfer.from ? data.stockOnHand : 0));
        if (fromQty < amount) throw new Error("Insufficient stock in the source zone.");
        balances[transfer.from] = fromQty - amount;
        balances[transfer.to] = Number(balances[transfer.to] || 0) + amount;
        tx.update(itemRef,{zoneBalances:balances,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid || null});
        tx.set(outgoing,{type:"transfer_out",quantityBefore:fromQty,quantityChange:-amount,quantityAfter:fromQty-amount,zone:transfer.from,transferId:transferRef.id,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid || null,createdAt:serverTimestamp()});
        tx.set(incoming,{type:"transfer_in",quantityBefore:Number(balances[transfer.to])-amount,quantityChange:amount,quantityAfter:balances[transfer.to],zone:transfer.to,transferId:transferRef.id,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid || null,createdAt:serverTimestamp()});
        tx.set(transferRef,{itemId:item.id,itemName:item.name,quantity:amount,baseUnit:data.baseUnit || data.unit || "unit",from:transfer.from,to:transfer.to,reason:transfer.reason.trim(),actorUid:auth.currentUser?.uid || null,createdAt:serverTimestamp()});
        const auditRef = doc(collection(db,"stores",STORE,"auditLogs"));
        tx.set(auditRef,buildAuditRecord({entityType:"inventory_transfer",entityId:transferRef.id,action:"stock_transfer_posted",actorUid:auth.currentUser?.uid || null,oldValue:{from:transfer.from,quantity:amount},newValue:{from:transfer.from,to:transfer.to,quantity:amount,itemId:item.id},details:{transferId:transferRef.id},sourceModule:"inventory",createdAt:serverTimestamp()}));
      });
      setNotice("Inter-zone transfer recorded with linked outbound and inbound movements.");
      setTransfer({...transfer,quantity:"",reason:""});
    } catch(err) { setError("Transfer failed: " + err.message); } finally { setBusy(false); }
  }

  function exportRows(rows, filename) {
    const csv = [Object.keys(rows[0] || {}).join(","), ...rows.map(row => Object.values(row).map(value => '"' + String(value ?? "").replaceAll('"','""') + '"').join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
  }
  const exportInventory = () => exportRows(visibleItems.map(x => ({sku:x.sku || x.id,item:x.name,zone:rowZone(x),onHand:x.stockOnHand ?? "",unit:x.baseUnit || x.unit || "",reorderPoint:x.reorderPoint ?? x.reorderLevel ?? "",unitCost:x.costPrice ?? "",lineValue:Number(x.stockOnHand || 0) * Number(x.costPrice || 0)})), "burgr-labb-stock-ledger.csv");
  const selectedLots = (selected?.lots || selected?.batches || []);
  const movementType = value => String(value || "").replaceAll("_"," ");

  return <section className="isc-workspace">
    <header className="isc-topbar">
      <div className="isc-title"><div className="isc-eyebrow">INVENTORY CONTROL / LIVE LEDGER</div><h1>Inventory & Stocktakes</h1><p>Balances, counts, transfers and item-level movement history.</p></div>
      <div className="isc-utilities"><button type="button" onClick={()=>setTab("counts")}><ClipboardCheck size={15}/> Start stocktake</button><button type="button" onClick={()=>setTab("par")}><SlidersHorizontal size={15}/> Reorder rules</button><button type="button" onClick={exportInventory}><Download size={15}/> Export ledger</button><button type="button" onClick={()=>window.print()}><ClipboardCheck size={15}/> Print</button></div>
      <div className="isc-tabrow">{TABS.map(([id,label])=><button type="button" key={id} className={tab===id?"active":""} onClick={()=>setTab(id)}>{label}</button>)}</div>
      <div className="isc-scope">
        <label><Warehouse size={14}/><select value={location} onChange={e=>setLocation(e.target.value)}><option value="all">All Locations</option>{ZONES.map(zone=><option key={zone}>{zone}</option>)}</select></label>
        <label className="isc-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search SKU, item, lot or supplier"/></label>
        <label><Filter size={14}/><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All status</option><option value="low">Below reorder</option><option value="out">Out of stock / 86'd</option><option value="expiry">Expiring / FEFO</option><option value="variance">Variance flagged</option><option value="inactive">Inactive</option></select></label>
      </div>
    </header>

    <div className="isc-kpis">
      <article><span>Known-cost stock valuation</span><strong>{money(valuation)}</strong><small>Saved unit costs only; missing costs excluded</small></article>
      <article><span>Low / reorder alerts</span><strong>{lowCount}</strong><small>Based on configured reorder rules</small></article>
      <article><span>Active stockouts</span><strong>{outCount}</strong><small>Zero on-hand active SKUs</small></article>
      <article><span>Expiring / FEFO watch</span><strong>{lotRows.length}</strong><small>Only recorded lot / batch entries</small></article>
      <article><span>Latest variance</span><strong>{money(varianceTotal)}</strong><small>Latest approved count · signed value</small></article>
    </div>

    {error && <div className="isc-alert error">{error}</div>}{notice && <div className="isc-alert success">{notice}</div>}

    <div className="isc-body">
      <aside className="isc-rail">
        <div className="isc-rail-head"><strong>Storage & categories</strong><small>{visibleItems.length} visible SKUs</small></div>
        <button type="button" className={location==="all"?"selected":""} onClick={()=>setLocation("all")}><Warehouse size={15}/> All storage zones <b>{items.length}</b></button>
        {ZONES.map(zone=><button type="button" key={zone} className={location===zone?"selected":""} onClick={()=>setLocation(zone)}><Package size={14}/>{zone}<b>{items.filter(x=>rowZone(x)===zone).length}</b></button>)}
        <div className="isc-rail-divider"/>
        <strong className="isc-rail-label">Item categories</strong>
        {[...new Set(items.map(x=>x.category).filter(Boolean))].sort().map(category=><button type="button" key={category} onClick={()=>{setQuery(category);setLocation("all");}}><Boxes size={14}/>{category}<b>{items.filter(x=>x.category===category).length}</b></button>)}
        <div className="isc-rail-foot"><span>Count coverage</span><strong>{known.length} / {items.length}</strong><small>Items with a numeric on-hand balance</small></div>
      </aside>

      <main className="isc-ledger">
        {tab==="stock" && <>
          <div className="isc-panel-head"><div><h2>Stock on hand</h2><p>Current item balances · select a row to inspect details.</p></div><span>{visibleItems.length} SKUs</span></div>
          <div className="isc-table-scroll"><table><thead><tr><th>Item / SKU</th><th>Zone</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Par / ROP</th><th>Unit cost</th><th>Line value</th><th>Status</th></tr></thead><tbody>
            {visibleItems.map(item=>{const onHand=Number(item.stockOnHand || 0),reserved=Number(item.committedQty || 0),available=onHand-reserved,low=getInventoryAlerts([item]).length>0,status=item.active===false?"Inactive":onHand<=0?"Out":low?"Reorder":"In stock";return <tr key={item.id} className={selectedId===item.id?"chosen":""} onClick={()=>setSelectedId(item.id)}><td><strong>{item.name || item.id}</strong><small>{item.sku || item.id}</small></td><td>{rowZone(item)}</td><td>{item.stockOnHand == null?"Not counted":qty(onHand,item.baseUnit || item.unit)}</td><td>{qty(reserved,item.baseUnit || item.unit)}</td><td>{qty(available,item.baseUnit || item.unit)}</td><td>{item.reorderPoint ?? item.reorderLevel ?? "—"}</td><td>{costOf(item)==null?"—":money(costOf(item))}</td><td>{costOf(item)==null?"—":money(onHand*costOf(item))}</td><td><span className={"isc-status "+(status==="In stock"?"ok":status==="Inactive"?"muted":"warn")}>{status}</span></td></tr>})}
          </tbody></table>{!visibleItems.length && <div className="isc-empty">{loading?"Loading inventory…":"No inventory items match this scope."}</div>}</div>
        </>}

        {tab==="counts" && <>
          <div className="isc-panel-head"><div><h2>Stocktake count sheet</h2><p>Blind count hides expected balances until manager review.</p></div><span>{items.length} live SKUs</span></div>
          <div className="isc-count-toolbar"><label>Count type<select value={countMode} onChange={e=>setCountMode(e.target.value)}><option>Full Count</option><option>Zone Cycle Count</option><option>Category Count</option></select></label><label>Category<select value={countCategory} onChange={e=>setCountCategory(e.target.value)}><option value="all">All categories</option>{[...new Set(items.map(x=>x.category).filter(Boolean))].sort().map(c=><option key={c}>{c}</option>)}</select></label><label>Zone / scope<select value={countZone} onChange={e=>setCountZone(e.target.value)}><option value="all">All locations</option>{ZONES.map(z=><option key={z}>{z}</option>)}</select></label></div>
          <form onSubmit={submitCount}><div className="isc-table-scroll"><table><thead><tr><th>Item / SKU</th><th>Storage zone</th><th>Count unit</th><th>Counted quantity</th><th>Quick note</th></tr></thead><tbody>{items.filter(x=>(countZone==="all"||rowZone(x)===countZone)&&(countMode!=="Category Count"||countCategory==="all"||x.category===countCategory)).map(item=><tr key={item.id}><td><strong>{item.name}</strong><small>{item.sku || item.id}</small></td><td>{rowZone(item)}</td><td>{item.countUnit || item.unit || "unit"}</td><td><input aria-label={"Counted quantity "+item.name} type="number" min="0" step="any" value={countInputs[item.id] ?? ""} onChange={e=>setCountInputs(v=>({...v,[item.id]:e.target.value}))}/></td><td><input aria-label={"Count note "+item.name} value={countNotes[item.id] || ""} onChange={e=>setCountNotes(v=>({...v,[item.id]:e.target.value}))} placeholder="Optional note"/></td></tr>)}</tbody></table></div><button className="isc-primary" disabled={busy || !items.length}>{busy?"Submitting…":"Submit blind count for manager review"}</button></form>
        </>}

        {tab==="movements" && <>
          <div className="isc-panel-head"><div><h2>Stock movements ledger</h2><p>Append-only history for the selected SKU.</p></div><span>{movements.length} entries</span></div>
          <div className="isc-table-scroll"><table><thead><tr><th>Movement type</th><th>When</th><th>Quantity change</th><th>Balance after</th><th>Reference / reason</th><th>Actor</th></tr></thead><tbody>{movements.map(m=><tr key={m.id}><td>{movementType(m.type)}</td><td>{dateLabel(m.createdAt)}</td><td>{m.quantityChange>0?"+":""}{m.quantityChange ?? "—"} {m.baseUnit || ""}</td><td>{m.quantityAfter ?? "—"}</td><td>{m.orderId || m.grnId || m.wasteId || m.stocktakeId || m.transferId || m.reason || "—"}</td><td>{m.actorUid || "System"}</td></tr>)}</tbody></table>{!movements.length&&<div className="isc-empty">{selected?"No movement records for this SKU.":"Select an inventory item."}</div>}</div>
        </>}

        {tab==="par" && <>
          <div className="isc-panel-head"><div><h2>Par & reorder rules</h2><p>Configure SKU-specific storage, units, par and supplier lead-time buffers.</p></div></div>
          {selected && <form className="isc-settings" onSubmit={savePar}><label>Inventory SKU<select value={selectedId} onChange={e=>setSelectedId(e.target.value)}>{items.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Storage zone<select value={settings.zone} onChange={e=>setSettings(v=>({...v,zone:e.target.value}))}>{ZONES.map(z=><option key={z}>{z}</option>)}</select></label><label>Count / storage unit<input value={settings.countUnit} onChange={e=>setSettings(v=>({...v,countUnit:e.target.value}))}/></label><label>1 count unit = base units<input type="number" min="0.000001" step="any" value={settings.countToBase} onChange={e=>setSettings(v=>({...v,countToBase:e.target.value}))}/></label><label>Purchase unit<input value={settings.purchaseUnit} onChange={e=>setSettings(v=>({...v,purchaseUnit:e.target.value}))}/></label><label>1 purchase unit = base units<input type="number" min="0.000001" step="any" value={settings.purchaseToBase} onChange={e=>setSettings(v=>({...v,purchaseToBase:e.target.value}))}/></label><label>Reorder point<input type="number" min="0" step="any" value={settings.reorderPoint} onChange={e=>setSettings(v=>({...v,reorderPoint:e.target.value}))}/></label><label>Weekday par<input type="number" min="0" step="any" value={settings.parWeekday} onChange={e=>setSettings(v=>({...v,parWeekday:e.target.value}))}/></label><label>Weekend / holiday par<input type="number" min="0" step="any" value={settings.parWeekend} onChange={e=>setSettings(v=>({...v,parWeekend:e.target.value}))}/></label><label>Safety buffer<input type="number" min="0" step="any" value={settings.safetyStock} onChange={e=>setSettings(v=>({...v,safetyStock:e.target.value}))}/></label><label>Supplier lead time (days)<input type="number" min="0" step="1" value={settings.leadTimeDays} onChange={e=>setSettings(v=>({...v,leadTimeDays:e.target.value}))}/></label><button className="isc-primary" disabled={busy}>{busy?"Saving…":"Save SKU rules"}</button></form>}
        </>}

        {tab==="lots" && <>
          <div className="isc-panel-head"><div><h2>Lot & expiry / FEFO</h2><p>Displays batch and expiry information only where it is already recorded.</p></div><span>{lotRows.length} recorded lots</span></div>
          <div className="isc-table-scroll"><table><thead><tr><th>Item</th><th>Lot / batch</th><th>Received</th><th>Expiry / use by</th><th>Remaining</th><th>Supplier</th></tr></thead><tbody>{lotRows.map((lot,i)=><tr key={lot.id || lot.batchId || i}><td>{lot.itemName}</td><td>{lot.lotNumber || lot.batchNumber || lot.batchId || "—"}</td><td>{lot.receivedAt || lot.receivedDate || "—"}</td><td>{lot.expiryDate || lot.useBy || "—"}</td><td>{lot.remainingQty ?? lot.quantity ?? "—"} {lot.unit}</td><td>{lot.supplierName || lot.supplierId || "—"}</td></tr>)}</tbody></table>{!lotRows.length&&<div className="isc-empty">No lot or expiry records are currently attached to inventory SKUs. Existing stock remains unchanged.</div>}</div>
        </>}
      </main>

      <aside className="isc-inspector">
        {selected ? <>
          <div className="isc-inspector-head"><div className="isc-avatar"><Package size={20}/></div><div><small>SELECTED INVENTORY SKU</small><h2>{selected.name || selected.id}</h2><span>{selected.sku || selected.id}</span></div></div>
          <div className="isc-balance"><span>Current on-hand</span><strong>{selected.stockOnHand == null?"Not counted":qty(selected.stockOnHand,selected.baseUnit || selected.unit)}</strong><small>{rowZone(selected)} · {selected.active===false?"Inactive":"Active record"}</small></div>
          <div className="isc-inspector-grid"><div><small>Unit cost</small><strong>{costOf(selected)==null?"Not set":money(costOf(selected))}</strong></div><div><small>Stock value</small><strong>{costOf(selected)==null?"—":money(Number(selected.stockOnHand || 0)*costOf(selected))}</strong></div><div><small>Reorder point</small><strong>{selected.reorderPoint ?? selected.reorderLevel ?? "—"}</strong></div><div><small>Available</small><strong>{qty(Number(selected.stockOnHand || 0)-Number(selected.committedQty || 0),selected.baseUnit || selected.unit)}</strong></div></div>
          <div className="isc-inspector-section"><h3>Recent movement timeline</h3>{movements.slice(0,6).map(m=><div className="isc-timeline" key={m.id}><i/><div><strong>{movementType(m.type)}</strong><small>{dateLabel(m.createdAt)} · {m.actorUid || "System"}</small><span>{m.quantityChange>0?"+":""}{m.quantityChange ?? "—"} {m.baseUnit || ""} · {m.reason || m.orderId || m.grnId || "Movement"}</span></div></div>)}{!movements.length&&<p className="isc-muted">No movement history available.</p>}</div>
          {manager && <><div className="isc-inspector-section"><h3>Manager stock adjustment</h3><form onSubmit={postAdjustment}><label>Quantity change (+ / −)<input type="number" step="any" value={adjustment.quantity} onChange={e=>setAdjustment(v=>({...v,quantity:e.target.value}))}/></label><label>Reason<input value={adjustment.reason} onChange={e=>setAdjustment(v=>({...v,reason:e.target.value}))} placeholder="Explain the adjustment"/></label><button className="isc-primary" disabled={busy}>{busy?"Posting…":"Post adjustment"}</button></form></div><div className="isc-inspector-section"><h3>Inter-zone transfer</h3><form onSubmit={saveTransfer}><label>Quantity<input type="number" min="0.0001" step="any" value={transfer.quantity} onChange={e=>setTransfer(v=>({...v,itemId:selected.id,quantity:e.target.value}))}/></label><label>From<select value={transfer.from} onChange={e=>setTransfer(v=>({...v,from:e.target.value}))}>{ZONES.map(z=><option key={z}>{z}</option>)}</select></label><label>To<select value={transfer.to} onChange={e=>setTransfer(v=>({...v,to:e.target.value}))}>{ZONES.map(z=><option key={z}>{z}</option>)}</select></label><label>Reason<input value={transfer.reason} onChange={e=>setTransfer(v=>({...v,reason:e.target.value}))}/></label><button className="isc-secondary" disabled={busy}><Truck size={14}/> Transfer stock</button></form></div></>}
          {!manager&&<div className="isc-locked"><ShieldCheck size={16}/> Manager / owner approval is required for balance adjustments and transfers.</div>}
          <div className="isc-inspector-section"><h3>Recipe / BOM linkage</h3><p>{selected.recipe?.length ? selected.recipe.map(line=>line.name || line.ingredientId || line.inventoryItemId).join(", ") : "No recipe component links recorded on this SKU."}</p></div>
        </> : <div className="isc-empty">Select a SKU to inspect its balance, movement history and controls.</div>}
      </aside>
    </div>

    <footer className="isc-dock"><div><strong>{pending.length} pending count approvals</strong><small>Manager review queue · expected quantities restricted</small></div><div><strong>{manager?"Manager / owner access":"Staff access"}</strong><small>Valuation uses saved unit cost · no GRN cost method changed</small></div><div><strong>Live Firestore snapshot</strong><small>Offline count queue is not enabled · export is available locally</small></div></footer>
  </section>;
}
