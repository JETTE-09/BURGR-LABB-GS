import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import {
  addDoc, collection, doc, onSnapshot, serverTimestamp, updateDoc
} from "firebase/firestore";
import { Plus, Search, Pencil, Package, X, Save, Layers, Tags, SlidersHorizontal, BookOpen, Power, Copy } from "lucide-react";
import "./products-menu-catalog.css";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const money = value => "₱" + Number(value || 0).toFixed(2);
const CHANNELS = [
  ["dine_in", "Dine-in"], ["takeout", "Takeout"],
  ["in_house_delivery", "In-house delivery"],
  ["grabfood", "GrabFood"], ["foodpanda", "Foodpanda"]
];
const DEFAULT_CATEGORIES = [
  { name: "Burgers", color: "#b3261e", sortOrder: 10 },
  { name: "Combos & Bundles", color: "#d97706", sortOrder: 20 },
  { name: "Sides", color: "#16845b", sortOrder: 30 },
  { name: "Drinks & Shakes", color: "#2563a6", sortOrder: 40 },
  { name: "Add-Ons", color: "#7553a5", sortOrder: 50 },
  { name: "Desserts", color: "#b45383", sortOrder: 60 }
];
const blankProduct = {
  name: "", sku: "", shortKitchenName: "", barcode: "", category: "Burgers",
  subcategory: "", description: "", allergens: "", sellingPrice: "", costPrice: "",
  prices: { dine_in: "", takeout: "", in_house_delivery: "", grabfood: "", foodpanda: "" },
  reportingClass: "Food", revenueAccount: "Food Sales", taxClassification: "VATable",
  prepMinutes: "8", prepStation: "grill_station", isMenuItem: true, active: true,
  available: true, daypart: "", availableFrom: "", availableTo: "",
  packagingItems: "", modifierGroupIds: ""
};

export default function ProductsMenuCatalog() {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [modifierGroups, setModifierGroups] = useState([]);
  const [priceBooks, setPriceBooks] = useState([]);
  const [tab, setTab] = useState("products");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(blankProduct);
  const [editing, setEditing] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [categoryForm, setCategoryForm] = useState({ name: "", parent: "", color: "#b3261e", sortOrder: "10", daypart: "", availableFrom: "", availableTo: "" });
  const [modifierForm, setModifierForm] = useState({ name: "", min: "0", max: "1", required: false, options: "Brioche Bun|0|default\nNo Onions|0|\nExtra Patty|45|" });
  const [priceBookForm, setPriceBookForm] = useState({ name: "", branchId: "main", channel: "dine_in", effectiveDate: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const stop = onSnapshot(collection(db, ...ROOT, "inventory"), snap => {
      setProducts(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p.recordType !== "raw_material").sort((a,b) => (a.name || "").localeCompare(b.name || "")));
      setLoading(false);
    }, err => { setError("Catalog access error: " + err.message); setLoading(false); });
    const stops = [
      ["catalogCategories", setCategories], ["modifierGroups", setModifierGroups], ["priceBooks", setPriceBooks]
    ].map(([path, setter]) => onSnapshot(collection(db, ...ROOT, path), snap => setter(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (a.sortOrder || 0) - (b.sortOrder || 0))), err => setError(path + " access error: " + err.message)));
    return () => { stop(); stops.forEach(fn => fn()); };
  }, []);

  const activeProducts = products.filter(p => p.active !== false);
  const filtered = useMemo(() => products.filter(p => [p.name,p.sku,p.shortKitchenName,p.category,p.subcategory].some(v => String(v || "").toLowerCase().includes(query.toLowerCase()))), [products,query]);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const setPrice = (key, value) => setForm(current => ({ ...current, prices: { ...current.prices, [key]: value } }));

  function startNew() {
    setEditing(null);
    setForm({ ...blankProduct, prices: { ...blankProduct.prices } });
    setError(""); setMessage(""); setShowForm(true);
  }
  function startEdit(p) {
    setEditing(p.id);
    setForm({
      ...blankProduct, ...p,
      prices: { ...blankProduct.prices, ...(p.prices || {}) },
      sellingPrice: String(p.sellingPrice ?? p.price ?? ""),
      costPrice: p.costPrice == null ? "" : String(p.costPrice),
      prepMinutes: String(p.prepMinutes ?? 8),
      allergens: Array.isArray(p.allergens) ? p.allergens.join(", ") : (p.allergens || ""),
      packagingItems: (p.packagingItems || []).map(x => x.inventoryId).join(", "),
      modifierGroupIds: (p.modifierGroupIds || []).join(", "),
      availableFrom: p.availabilitySchedule?.from || "",
      availableTo: p.availabilitySchedule?.to || ""
    });
    setError(""); setMessage(""); setShowForm(true);
  }
  async function audit(action, entityType, entityId, oldValue, newValue) {
    await addDoc(collection(db, ...ROOT, "auditLogs"), {
      action, entityType, entityId, oldValue: oldValue ?? null, newValue: newValue ?? null,
      actorUid: auth.currentUser?.uid || null, user_id: auth.currentUser?.uid || null,
      timestamp: serverTimestamp(), createdAt: serverTimestamp()
    });
  }
  async function saveProduct(e) {
    e.preventDefault(); setError(""); setMessage("");
    const name = form.name.trim(), price = Number(form.sellingPrice), cost = form.costPrice === "" ? null : Number(form.costPrice);
    if (!name) return setError("Product display name is required.");
    if (form.sellingPrice === "" || !Number.isFinite(price) || price < 0) return setError("Enter a valid base price.");
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return setError("Enter a valid cost price.");
    const prep = Number(form.prepMinutes);
    if (!Number.isFinite(prep) || prep < 0) return setError("Prep minutes must be zero or greater.");
    const packagingItems = form.packagingItems.split(",").map(x => x.trim()).filter(Boolean).map(inventoryId => ({ inventoryId, quantity: 1 }));
    const modifierGroupIds = form.modifierGroupIds.split(",").map(x => x.trim()).filter(Boolean);
    const payload = {
      name, sku: form.sku.trim(), sku_id: form.sku.trim(), shortKitchenName: form.shortKitchenName.trim() || name.slice(0, 18).toUpperCase(),
      barcode: form.barcode.trim(), category: form.category.trim() || "Other", subcategory: form.subcategory.trim(),
      description: form.description.trim(), allergens: form.allergens.split(",").map(x => x.trim()).filter(Boolean),
      sellingPrice: price, costPrice: cost, prices: Object.fromEntries(Object.entries(form.prices).map(([k,v]) => [k, v === "" ? null : Number(v)])),
      reportingClass: form.reportingClass, revenueAccount: form.revenueAccount, taxClassification: form.taxClassification,
      prepMinutes: prep, prepStation: form.prepStation, packagingItems, modifierGroupIds,
      daypart: form.daypart.trim(), availabilitySchedule: { from: form.availableFrom || null, to: form.availableTo || null },
      isMenuItem: !!form.isMenuItem, active: !!form.active, available: !!form.available,
      updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || null
    };
    if (Object.values(payload.prices).some(v => v !== null && (!Number.isFinite(v) || v < 0))) return setError("Channel prices must be valid non-negative amounts.");
    setBusy(true);
    try {
      if (editing) {
        const ref = doc(db, ...ROOT, "inventory", editing);
        const before = products.find(p => p.id === editing);
        await updateDoc(ref, payload);
        await audit("product_updated", "product", editing, { name: before?.name, sellingPrice: before?.sellingPrice, prices: before?.prices, available: before?.available }, { name, sellingPrice: price, prices: payload.prices, available: payload.available });
        setMessage("Product updated and change logged.");
      } else {
        const ref = await addDoc(collection(db, ...ROOT, "inventory"), { ...payload, createdAt: serverTimestamp(), createdBy: auth.currentUser?.uid || null, recordType: "finished_product" });
        await audit("product_created", "product", ref.id, null, { name, sku: payload.sku, sellingPrice: price });
        setMessage("Product added to the master catalog.");
      }
      setShowForm(false); setEditing(null);
    } catch (err) { setError("Could not save product: " + err.message); }
    finally { setBusy(false); }
  }
  async function toggleAvailability(p) {
    try {
      const next = p.available === false;
      await updateDoc(doc(db, ...ROOT, "inventory", p.id), { available: next, updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || null });
      await audit(next ? "product_restocked" : "product_86d", "product", p.id, { available: !next }, { available: next });
      setMessage(next ? p.name + " is available across POS channels." : p.name + " marked 86 / out of stock.");
    } catch (err) { setError("Could not change availability: " + err.message); }
  }
  async function saveCategory(e) {
    e.preventDefault(); if (!categoryForm.name.trim()) return setError("Enter a category name.");
    setBusy(true); try {
      const ref = await addDoc(collection(db, ...ROOT, "catalogCategories"), { ...categoryForm, sortOrder: Number(categoryForm.sortOrder || 0), createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || null });
      await audit("category_created", "category", ref.id, null, categoryForm); setCategoryForm({ name:"", parent:"", color:"#b3261e", sortOrder:"10", daypart:"", availableFrom:"", availableTo:"" }); setMessage("POS category created.");
    } catch(err) { setError("Could not save category: " + err.message); } finally { setBusy(false); }
  }
  async function saveModifier(e) {
    e.preventDefault(); if (!modifierForm.name.trim()) return setError("Enter a modifier group name.");
    const options = modifierForm.options.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
      const [name, price, flag] = line.split("|");
      return { name: (name || "").trim(), price: Number(price || 0), default: flag?.trim().toLowerCase() === "default", recipeAdjustments: [] };
    });
    if (!options.length || options.some(x => !x.name || !Number.isFinite(x.price) || x.price < 0)) return setError("Modifier options must have a name and valid price. Use Name|Price|default.");
    const min = Number(modifierForm.min), max = Number(modifierForm.max);
    if (!Number.isInteger(min) || min < 0 || !Number.isInteger(max) || max < min) return setError("Modifier max must be an integer greater than or equal to min.");
    setBusy(true); try {
      const ref = await addDoc(collection(db, ...ROOT, "modifierGroups"), { name: modifierForm.name.trim(), min, max, required: modifierForm.required, options, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || null });
      await audit("modifier_group_created", "modifier_group", ref.id, null, modifierForm); setModifierForm({ name:"", min:"0", max:"1", required:false, options:"" }); setMessage("Modifier group created.");
    } catch(err) { setError("Could not save modifier group: " + err.message); } finally { setBusy(false); }
  }
  async function savePriceBook(e) {
    e.preventDefault(); if (!priceBookForm.name.trim()) return setError("Enter a price book name.");
    setBusy(true); try {
      const ref = await addDoc(collection(db, ...ROOT, "priceBooks"), { ...priceBookForm, effectiveDate: priceBookForm.effectiveDate || null, status:"scheduled", createdAt:serverTimestamp(), updatedAt:serverTimestamp(), updatedBy:auth.currentUser?.uid || null });
      await audit("price_book_created", "price_book", ref.id, null, priceBookForm); setPriceBookForm({ name:"", branchId:"main", channel:"dine_in", effectiveDate:"" }); setMessage("Price book created. Add channel overrides on each SKU to activate its prices.");
    } catch(err) { setError("Could not save price book: " + err.message); } finally { setBusy(false); }
  }

  return <section className="ic-workspace pm-workspace">
    <div className="ic-heading"><div><div className="eyebrow">MASTER SKU · POS MENU · PRICING</div><h1>Products & Menu Catalog</h1><p className="lead">One master SKU for every sales channel, with POS controls and ERP reporting kept separate.</p></div><button className="ic-primary" onClick={startNew}><Plus size={16}/> Add product</button></div>
    <div className="ic-summary"><div><Package/><span>Master SKUs</span><strong>{products.length}</strong></div><div><span>Active</span><strong>{activeProducts.length}</strong></div><div><span>POS menu items</span><strong>{products.filter(p=>p.isMenuItem && p.active!==false).length}</strong></div><div><span>86 / unavailable</span><strong>{products.filter(p=>p.available===false).length}</strong></div></div>
    {error && <div className="ic-alert error">{error}</div>}{message && <div className="ic-alert success">{message}</div>}
    <div className="pm-tabs">
      <button className={tab==="products"?"active":""} onClick={()=>setTab("products")}><Package size={15}/> Products & SKUs</button>
      <button className={tab==="categories"?"active":""} onClick={()=>setTab("categories")}><Layers size={15}/> POS Categories</button>
      <button className={tab==="modifiers"?"active":""} onClick={()=>setTab("modifiers")}><SlidersHorizontal size={15}/> Modifier Groups</button>
      <button className={tab==="prices"?"active":""} onClick={()=>setTab("prices")}><BookOpen size={15}/> Price Books</button>
    </div>
    {showForm && <form className="ic-form pm-product-form" onSubmit={saveProduct}>
      <div className="ic-form-heading"><div><h2>{editing?"Edit master SKU":"New master SKU"}</h2><p>Pricing overrides and menu display settings stay on this single product record.</p></div><button type="button" className="ic-icon-button" onClick={()=>setShowForm(false)}><X size={18}/></button></div>
      <div className="pm-form-section"><h3>Identity & POS placement</h3><div className="ic-fields">
        <label>Display name *<input required value={form.name} onChange={e=>set("name",e.target.value)} placeholder="Classic Cheeseburger"/></label>
        <label>SKU / Internal code<input value={form.sku} onChange={e=>set("sku",e.target.value)} placeholder="BURG-001"/></label>
        <label>Short kitchen name<input value={form.shortKitchenName} onChange={e=>set("shortKitchenName",e.target.value)} placeholder="DBL SMASH CHZ"/></label>
        <label>Barcode<input value={form.barcode} onChange={e=>set("barcode",e.target.value)}/></label>
        <label>POS parent category<select value={form.category} onChange={e=>set("category",e.target.value)}>{[...new Set([...categories.map(c=>c.name),...DEFAULT_CATEGORIES.map(c=>c.name),form.category])].filter(Boolean).map(c=><option key={c}>{c}</option>)}</select></label>
        <label>Subcategory<input value={form.subcategory} onChange={e=>set("subcategory",e.target.value)} placeholder="Smash Burgers"/></label>
        <label className="ic-wide">Description<input value={form.description} onChange={e=>set("description",e.target.value)} placeholder="Menu description"/></label>
        <label className="ic-wide">Allergen tags<input value={form.allergens} onChange={e=>set("allergens",e.target.value)} placeholder="Wheat, dairy, egg (comma separated)"/></label>
      </div></div>
      <div className="pm-form-section"><h3>Price books · one SKU, multiple channels</h3><div className="ic-fields">
        <label>Base price / Dine-in (₱) *<input required type="number" min="0" step="0.01" value={form.sellingPrice} onChange={e=>set("sellingPrice",e.target.value)}/></label>
        <label>Cost price (₱)<input type="number" min="0" step="0.01" value={form.costPrice} onChange={e=>set("costPrice",e.target.value)}/></label>
        {CHANNELS.filter(([key])=>key!=="dine_in").map(([key,label])=><label key={key}>{label} override (₱)<input type="number" min="0" step="0.01" value={form.prices[key] ?? ""} onChange={e=>setPrice(key,e.target.value)} placeholder="Use base price"/></label>)}
      </div><p className="pm-hint">Blank override = base price. Product IDs and recipe links remain unchanged across channels.</p></div>
      <div className="pm-form-section"><h3>ERP, tax & kitchen routing</h3><div className="ic-fields">
        <label>Reporting class<select value={form.reportingClass} onChange={e=>set("reportingClass",e.target.value)}>{["Food","Beverage","Packaging","Merchandise","Other"].map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Revenue account<input value={form.revenueAccount} onChange={e=>set("revenueAccount",e.target.value)}/></label>
        <label>Tax classification<select value={form.taxClassification} onChange={e=>set("taxClassification",e.target.value)}>{["VATable","VAT-Exempt","Zero-Rated","Non-VAT"].map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Prep station<select value={form.prepStation} onChange={e=>set("prepStation",e.target.value)}>{["grill_station","fryer_station","drink_bar","expediter","cold_prep","dessert_station"].map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Estimated prep (minutes)<input type="number" min="0" step="1" value={form.prepMinutes} onChange={e=>set("prepMinutes",e.target.value)}/></label>
        <label>Modifier group IDs<input value={form.modifierGroupIds} onChange={e=>set("modifierGroupIds",e.target.value)} placeholder="Paste group IDs, comma separated"/></label>
        <label className="ic-wide">Packaging inventory IDs<input value={form.packagingItems} onChange={e=>set("packagingItems",e.target.value)} placeholder="Inventory document IDs, comma separated"/></label>
      </div></div>
      <div className="pm-form-section"><h3>Availability & daypart</h3><div className="ic-fields">
        <label>Daypart / menu schedule<input value={form.daypart} onChange={e=>set("daypart",e.target.value)} placeholder="Breakfast Menu"/></label>
        <label>Available from<input type="time" value={form.availableFrom} onChange={e=>set("availableFrom",e.target.value)}/></label>
        <label>Available until<input type="time" value={form.availableTo} onChange={e=>set("availableTo",e.target.value)}/></label>
      </div><div className="ic-options"><label><input type="checkbox" checked={form.isMenuItem} onChange={e=>set("isMenuItem",e.target.checked)}/> Show in POS menu</label><label><input type="checkbox" checked={form.active} onChange={e=>set("active",e.target.checked)}/> Active SKU</label><label><input type="checkbox" checked={form.available} onChange={e=>set("available",e.target.checked)}/> Available / not 86'd</label></div></div>
      <div className="ic-form-actions"><button type="button" className="ic-secondary" onClick={()=>setShowForm(false)}>Cancel</button><button className="ic-primary" disabled={busy}><Save size={15}/>{busy?"Saving…":"Save master SKU"}</button></div>
    </form>}
    {tab==="products" && <div className="ic-list-panel"><div className="ic-list-heading"><div><h2>Master product catalog</h2><p>POS and channel availability use the same SKU.</p></div><div className="ic-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name, SKU, category…"/></div></div>
      {loading?<p className="ic-empty">Loading catalog…</p>:!filtered.length?<p className="ic-empty">No products found. Add your first menu SKU.</p>:<div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Product / SKU</th><th>POS category</th><th>Reporting / tax</th><th>Base price</th><th>Channel prices</th><th>Availability</th><th></th></tr></thead><tbody>{filtered.map(p=><tr key={p.id}><td><strong>{p.name}</strong><small className="pm-subline">{p.sku||"No SKU"} · {p.shortKitchenName||"No kitchen label"}</small></td><td>{p.category||"—"}{p.subcategory?<small className="pm-subline">{p.subcategory}</small>:null}</td><td>{p.reportingClass||"Food"}<small className="pm-subline">{p.taxClassification||"VATable"}</small></td><td>{money(p.sellingPrice??p.price)}</td><td>{CHANNELS.slice(1).filter(([key])=>p.prices?.[key]!=null).map(([key,label])=><small className="pm-price-line" key={key}>{label}: {money(p.prices[key])}</small>)}</td><td><button className={"pm-availability "+(p.available===false?"off":"on")} onClick={()=>toggleAvailability(p)}><Power size={13}/>{p.available===false?"86 / Out":"Available"}</button></td><td><button className="pm-edit" onClick={()=>startEdit(p)}><Pencil size={14}/> Edit</button></td></tr>)}</tbody></table></div>}
    </div>}
    {tab==="categories" && <div className="pm-two-col"><div className="ic-list-panel"><h2><Tags size={17}/> POS display categories</h2><p className="pm-hint">Customer-facing navigation only; reporting class remains on each SKU.</p>{categories.length?categories.map(c=><div className="pm-record" key={c.id}><span className="pm-color" style={{background:c.color||"#777"}}/><div><strong>{c.name}</strong><small>{c.parent||"Parent category"} · sort {c.sortOrder||0} {c.daypart?"· "+c.daypart:""}</small></div></div>):DEFAULT_CATEGORIES.map(c=><div className="pm-record" key={c.name}><span className="pm-color" style={{background:c.color}}/><div><strong>{c.name}</strong><small>Suggested starter category · sort {c.sortOrder}</small></div></div>)}</div><form className="ic-form" onSubmit={saveCategory}><h2>Create category</h2><label>Category name<input required value={categoryForm.name} onChange={e=>setCategoryForm({...categoryForm,name:e.target.value})}/></label><label>Parent category (optional)<input value={categoryForm.parent} onChange={e=>setCategoryForm({...categoryForm,parent:e.target.value})} placeholder="e.g. Burgers"/></label><div className="ic-fields"><label>Button color<input type="color" value={categoryForm.color} onChange={e=>setCategoryForm({...categoryForm,color:e.target.value})}/></label><label>Sort order<input type="number" value={categoryForm.sortOrder} onChange={e=>setCategoryForm({...categoryForm,sortOrder:e.target.value})}/></label><label>Daypart<input value={categoryForm.daypart} onChange={e=>setCategoryForm({...categoryForm,daypart:e.target.value})}/></label><label>From<input type="time" value={categoryForm.availableFrom} onChange={e=>setCategoryForm({...categoryForm,availableFrom:e.target.value})}/></label><label>Until<input type="time" value={categoryForm.availableTo} onChange={e=>setCategoryForm({...categoryForm,availableTo:e.target.value})}/></label></div><button className="ic-primary" disabled={busy}><Plus size={15}/> Save category</button></form></div>}
    {tab==="modifiers" && <div className="pm-two-col"><div className="ic-list-panel"><h2>Modifier groups</h2><p className="pm-hint">Set min/max choices and defaults. Recipe adjustments can be attached to each option in the next recipe workflow.</p>{modifierGroups.map(g=><div className="pm-record" key={g.id}><div><strong>{g.name}</strong><small>{g.required?"Required":"Optional"} · choose {g.min}–{g.max}</small><small>{(g.options||[]).map(o=>o.name+" ("+money(o.price)+")").join(" · ")}</small></div></div>)}{!modifierGroups.length&&<p className="ic-empty">No modifier groups created yet.</p>}</div><form className="ic-form" onSubmit={saveModifier}><h2>New modifier group</h2><label>Group name<input required value={modifierForm.name} onChange={e=>setModifierForm({...modifierForm,name:e.target.value})} placeholder="Paid Add-ons"/></label><div className="ic-fields"><label>Minimum choices<input type="number" min="0" value={modifierForm.min} onChange={e=>setModifierForm({...modifierForm,min:e.target.value})}/></label><label>Maximum choices<input type="number" min="0" value={modifierForm.max} onChange={e=>setModifierForm({...modifierForm,max:e.target.value})}/></label></div><label className="pm-check"><input type="checkbox" checked={modifierForm.required} onChange={e=>setModifierForm({...modifierForm,required:e.target.checked})}/> Required group</label><label>Options (one per line: Name|Upcharge|default)<textarea rows="7" value={modifierForm.options} onChange={e=>setModifierForm({...modifierForm,options:e.target.value})}/></label><p className="pm-hint">Example: Extra Patty|45|default. Removals use ₱0. Nested modifiers and recipe-linked stock deductions are not yet activated.</p><button className="ic-primary" disabled={busy}><Plus size={15}/> Save modifier group</button></form></div>}
    {tab==="prices" && <div className="pm-two-col"><div className="ic-list-panel"><h2>Branch & channel price books</h2><p className="pm-hint">Price overrides are stored on the master SKU. These books define channel, branch and effective date for future rollout.</p>{priceBooks.map(b=><div className="pm-record" key={b.id}><div><strong>{b.name}</strong><small>Branch: {b.branchId} · {CHANNELS.find(c=>c[0]===b.channel)?.[1]||b.channel}</small><small>{b.effectiveDate?"Effective "+b.effectiveDate:"No effective date"} · {b.status||"draft"}</small></div></div>)}{!priceBooks.length&&<p className="ic-empty">No price books yet.</p>}</div><form className="ic-form" onSubmit={savePriceBook}><h2>Create price book</h2><label>Name<input required value={priceBookForm.name} onChange={e=>setPriceBookForm({...priceBookForm,name:e.target.value})} placeholder="Takeout price book"/></label><div className="ic-fields"><label>Branch ID<input value={priceBookForm.branchId} onChange={e=>setPriceBookForm({...priceBookForm,branchId:e.target.value})}/></label><label>Sales channel<select value={priceBookForm.channel} onChange={e=>setPriceBookForm({...priceBookForm,channel:e.target.value})}>{CHANNELS.map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label>Effective date<input type="date" value={priceBookForm.effectiveDate} onChange={e=>setPriceBookForm({...priceBookForm,effectiveDate:e.target.value})}/></label></div><button className="ic-primary" disabled={busy}><Plus size={15}/> Save price book</button></form></div>}
    <p className="pm-footer-note">Recipe BOM remains linked to the same inventory SKU. Category, price, availability and modifier changes are audit logged.</p>
  </section>;
}
