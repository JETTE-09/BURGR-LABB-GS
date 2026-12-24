import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import "./catalog-pro.css";
import {
  addDoc, collection, doc, onSnapshot, serverTimestamp, updateDoc, writeBatch
} from "firebase/firestore";
import { Plus, Search, Pencil, Package, Save, Layers, Tags, SlidersHorizontal, CircleDollarSign, Power, X } from "lucide-react";

const STORE = "burgr-labb";
const money = value => "₱" + Number(value || 0).toFixed(2);
const channels = ["Dine-in", "Takeout", "In-house Delivery", "GrabFood", "Foodpanda"];
const emptyForm = {
  name:"", sku:"", shortName:"", barcode:"", category:"", subcategory:"",
  description:"", allergens:"", sellingPrice:"", costPrice:"", reportingClass:"Food",
  revenueAccount:"", taxClass:"VATable", prepMinutes:"", station:"grill_station",
  sortOrder:"0", buttonColor:"#8B4B38", thumbnailUrl:"", active:true, isMenuItem:true,
  outOfStock:false, daypart:"", availableFrom:"", availableTo:"",
  prices:{}, packagingSku:"", packagingQty:"1", effectiveDate:""
};
const tabs = [
  ["products","Products",Package],["categories","Categories",Layers],
  ["pricebooks","Price books",CircleDollarSign],["modifiers","Modifiers",SlidersHorizontal]
];

export default function InventoryCatalog() {
  const [products,setProducts]=useState([]);
  const [catalog,setCatalog]=useState([]);
  const [loading,setLoading]=useState(true);
  const [query,setQuery]=useState("");
  const [tab,setTab]=useState("products");
  const [form,setForm]=useState(emptyForm);
  const [editing,setEditing]=useState(null);
  const [showForm,setShowForm]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [categoryForm,setCategoryForm]=useState({name:"",parent:"",sortOrder:"0",color:"#8B4B38",daypart:""});
  const [modifierForm,setModifierForm]=useState({name:"",min:0,max:1,required:false,options:"",station:""});
  const [priceForm,setPriceForm]=useState({name:"",channel:"Takeout",productId:"",price:"",effectiveDate:""});
  const [selectedProduct,setSelectedProduct]=useState("");

  useEffect(()=>{
    const stopProducts=onSnapshot(collection(db,"stores",STORE,"inventory"),snap=>{
      setProducts(snap.docs.map(d=>({id:d.id,...d.data()})).filter(x=>x.isMenuItem===true).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0)||(a.name||"").localeCompare(b.name||"")));
      setLoading(false);
    },err=>{setError("Could not load products: "+err.message);setLoading(false);});
    const stopCatalog=onSnapshot(collection(db,"stores",STORE,"catalog"),snap=>setCatalog(snap.docs.map(d=>({id:d.id,...d.data()}))),err=>setError("Catalog settings access error: "+err.message));
    return ()=>{stopProducts();stopCatalog();};
  },[]);

  const categories=catalog.filter(x=>x.type==="category").sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
  const modifierGroups=catalog.filter(x=>x.type==="modifier_group");
  const priceBooks=catalog.filter(x=>x.type==="price_book");
  const filtered=useMemo(()=>products.filter(p=>[p.name,p.sku,p.shortName,p.category,p.subcategory].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase()))),[products,query]);

  function startNew(){setEditing(null);setForm(emptyForm);setError("");setMessage("");setShowForm(true);}
  function startEdit(p){
    setEditing(p.id);
    setForm({...emptyForm,...p,sku:p.sku||"",shortName:p.shortName||"",barcode:p.barcode||"",sellingPrice:String(p.sellingPrice??p.price??""),costPrice:p.costPrice==null?"":String(p.costPrice),prepMinutes:String(p.prepMinutes??""),sortOrder:String(p.sortOrder??0),packagingQty:String(p.packagingQty??1),prices:p.prices||{}});
    setError("");setMessage("");setShowForm(true);
  }
  async function audit(action,entityId,oldValue,newValue){
    await addDoc(collection(db,"stores",STORE,"auditLogs"),{
      module:"catalog",action,entityId,actorUid:auth.currentUser?.uid||null,
      oldValue:oldValue??null,newValue:newValue??null,createdAt:serverTimestamp()
    });
  }
  async function saveProduct(e){
    e.preventDefault();setError("");setMessage("");
    const name=form.name.trim(),price=Number(form.sellingPrice),cost=form.costPrice===""?null:Number(form.costPrice);
    if(!name)return setError("Enter a product display name.");
    if(form.sellingPrice===""||!Number.isFinite(price)||price<0)return setError("Enter a valid base dine-in price.");
    if(cost!==null&&(!Number.isFinite(cost)||cost<0))return setError("Enter a valid cost price.");
    const payload={
      name,sku:form.sku.trim(),shortName:form.shortName.trim(),barcode:form.barcode.trim(),
      category:form.category.trim(),subcategory:form.subcategory.trim(),description:form.description.trim(),
      allergens:form.allergens.split(",").map(x=>x.trim()).filter(Boolean),
      sellingPrice:price,costPrice:cost,prices:Object.fromEntries(Object.entries(form.prices||{}).filter(([,v])=>v!==""&&Number.isFinite(Number(v))).map(([k,v])=>[k,Number(v)])),
      reportingClass:form.reportingClass,revenueAccount:form.revenueAccount.trim(),taxClass:form.taxClass,
      prepMinutes:Math.max(0,Number(form.prepMinutes)||0),station:form.station,
      sortOrder:Number(form.sortOrder)||0,buttonColor:form.buttonColor,thumbnailUrl:form.thumbnailUrl.trim(),
      active:form.active,isMenuItem:form.isMenuItem,outOfStock:form.outOfStock,
      daypart:form.daypart.trim(),availableFrom:form.availableFrom,availableTo:form.availableTo,
      packagingSku:form.packagingSku.trim(),packagingQty:Math.max(0,Number(form.packagingQty)||0),
      effectiveDate:form.effectiveDate||null,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null
    };
    setBusy(true);
    try{
      if(editing){
        const old=products.find(p=>p.id===editing)||null;
        await updateDoc(doc(db,"stores",STORE,"inventory",editing),payload);
        await audit("product_updated",editing,old,{...payload,updatedAt:null});
        setMessage("Product catalog details updated.");
      }else{
        const ref=doc(collection(db,"stores",STORE,"inventory"));
        await import("firebase/firestore").then(({setDoc})=>setDoc(ref,{...payload,recordType:"finished_product",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||null}));
        await audit("product_created",ref.id,null,{...payload,createdAt:null});
        setMessage("Product added. Existing recipe and inventory records were not changed.");
      }
      setShowForm(false);setEditing(null);setForm(emptyForm);
    }catch(err){setError("Could not save product: "+err.message);}
    finally{setBusy(false);}
  }
  async function toggleAvailability(p){
    const next={outOfStock:!p.outOfStock,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null};
    try{
      await updateDoc(doc(db,"stores",STORE,"inventory",p.id),next);
      await audit("availability_changed",p.id,{outOfStock:!!p.outOfStock},{outOfStock:!p.outOfStock});
      setMessage(p.outOfStock?"Product marked available.":"Product marked 86 / out of stock.");
    }catch(err){setError("Could not update availability: "+err.message);}
  }
  async function saveCatalogRecord(e,type){
    e.preventDefault();setBusy(true);setError("");setMessage("");
    try{
      let payload={type,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null};
      if(type==="category"){
        if(!categoryForm.name.trim())throw new Error("Enter a category name.");
        payload={...payload,...categoryForm,name:categoryForm.name.trim(),sortOrder:Number(categoryForm.sortOrder)||0};
      }else if(type==="modifier_group"){
        const options=modifierForm.options.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>{
          const [name,price="0",ingredientId=""]=line.split("|").map(x=>x.trim());
          return {name,price:Number(price)||0,ingredientId,default:false};
        });
        if(!modifierForm.name.trim()||!options.length)throw new Error("Enter a modifier group and at least one option (one per line: Name | price | ingredient ID).");
        if(Number(modifierForm.max)<Number(modifierForm.min))throw new Error("Maximum selections cannot be below minimum.");
        payload={...payload,...modifierForm,name:modifierForm.name.trim(),min:Number(modifierForm.min),max:Number(modifierForm.max),options};
      }else{
        const price=Number(priceForm.price);
        if(!priceForm.productId||!Number.isFinite(price)||price<0)throw new Error("Select a product and enter a valid channel price.");
        payload={...payload,name:priceForm.name.trim()||priceForm.channel,channel:priceForm.channel,productId:priceForm.productId,price,effectiveDate:priceForm.effectiveDate||null};
      }
      const ref=doc(collection(db,"stores",STORE,"catalog"));
      const {setDoc}=await import("firebase/firestore");
      await setDoc(ref,{...payload,createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||null});
      if(type==="price_book"){
        const product=products.find(p=>p.id===priceForm.productId);
        const isFuture=!!priceForm.effectiveDate && priceForm.effectiveDate>new Date().toISOString().slice(0,10);
        await updateDoc(doc(db,"stores",STORE,"inventory",priceForm.productId),{
          ...(isFuture ? {priceSchedules:[...(product?.priceSchedules||[]),{channel:priceForm.channel,price:Number(priceForm.price),effectiveDate:priceForm.effectiveDate}]} : {prices:{...(product?.prices||{}),[priceForm.channel]:Number(priceForm.price)}}),
          updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||null
        });
      }
      await audit(type+"_created",ref.id,null,{...payload,createdAt:null});
      setMessage(type==="category"?"Category saved.":type==="modifier_group"?"Modifier group saved.":"Channel price override saved.");
    }catch(err){setError(err.message);}
    finally{setBusy(false);}
  }

  return <section className="ic-workspace catalog-pro">
    <div className="ic-heading"><div><div className="eyebrow">PRODUCTS & MENU MANAGEMENT</div><h1>Products & Menu Catalog</h1><p className="lead">One master SKU, channel-aware prices, operational controls and clean ERP reporting.</p></div><button className="ic-primary" onClick={()=>{setTab("products");startNew();}}><Plus size={16}/> Add product</button></div>
    <div className="ic-summary">
      <div><Package/><span>Menu SKUs</span><strong>{products.length}</strong></div>
      <div><span>Available</span><strong>{products.filter(p=>p.active!==false&&!p.outOfStock).length}</strong></div>
      <div><span>86 / unavailable</span><strong>{products.filter(p=>p.outOfStock||p.active===false).length}</strong></div>
      <div><span>Modifier groups</span><strong>{modifierGroups.length}</strong></div>
    </div>
    {error&&<div className="ic-alert error">{error}</div>}{message&&<div className="ic-alert success">{message}</div>}
    <div className="catalog-tabs">{tabs.map(([id,label,Icon])=><button key={id} className={tab===id?"active":""} onClick={()=>{setTab(id);setShowForm(false);}}><Icon size={16}/>{label}</button>)}</div>

    {tab==="products"&&<>
      {showForm&&<form className="ic-form" onSubmit={saveProduct}>
        <div className="ic-form-heading"><div><h2>{editing?"Edit master SKU":"Create master SKU"}</h2><p>Product details, POS controls and ERP classifications stay on one inventory record.</p></div><button type="button" className="ic-icon-button" onClick={()=>setShowForm(false)}><X size={18}/></button></div>
        <div className="catalog-form-grid">
          <label>Display name *<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Classic Cheeseburger"/></label>
          <label>SKU / internal code<input value={form.sku} onChange={e=>setForm({...form,sku:e.target.value})} placeholder="BURG-001"/></label>
          <label>Short kitchen name<input value={form.shortName} onChange={e=>setForm({...form,shortName:e.target.value})} placeholder="DBL SMASH CHZ"/></label>
          <label>Barcode<input value={form.barcode} onChange={e=>setForm({...form,barcode:e.target.value})}/></label>
          <label>POS category<input list="catalog-categories" value={form.category} onChange={e=>setForm({...form,category:e.target.value})} placeholder="Burgers"/></label>
          <label>Subcategory<input value={form.subcategory} onChange={e=>setForm({...form,subcategory:e.target.value})} placeholder="Smash Burgers"/></label>
          <label>Dine-in base price (₱) *<input required type="number" min="0" step=".01" value={form.sellingPrice} onChange={e=>setForm({...form,sellingPrice:e.target.value})}/></label>
          <label>Cost price (₱)<input type="number" min="0" step=".01" value={form.costPrice} onChange={e=>setForm({...form,costPrice:e.target.value})}/></label>
          {channels.slice(1).map(channel=><label key={channel}>{channel} price (₱)<input type="number" min="0" step=".01" value={form.prices?.[channel]??""} onChange={e=>setForm({...form,prices:{...form.prices,[channel]:e.target.value}})} placeholder="Use base price"/></label>)}
          <label>Reporting class<select value={form.reportingClass} onChange={e=>setForm({...form,reportingClass:e.target.value})}><option>Food</option><option>Beverage</option><option>Packaging</option><option>Merchandise</option><option>Other</option></select></label>
          <label>Revenue account<input value={form.revenueAccount} onChange={e=>setForm({...form,revenueAccount:e.target.value})} placeholder="e.g. 4100 - Food Sales"/></label>
          <label>Tax classification<select value={form.taxClass} onChange={e=>setForm({...form,taxClass:e.target.value})}><option>VATable</option><option>VAT-Exempt</option><option>Zero-Rated</option></select></label>
          <label>Prep time (minutes)<input type="number" min="0" step="1" value={form.prepMinutes} onChange={e=>setForm({...form,prepMinutes:e.target.value})}/></label>
          <label>Prep station<select value={form.station} onChange={e=>setForm({...form,station:e.target.value})}><option value="grill_station">Grill</option><option value="fryer_station">Fryer</option><option value="drink_bar">Drink bar</option><option value="expediter">Expediter</option></select></label>
          <label>Button sort order<input type="number" value={form.sortOrder} onChange={e=>setForm({...form,sortOrder:e.target.value})}/></label>
          <label>Button color<input type="color" value={form.buttonColor} onChange={e=>setForm({...form,buttonColor:e.target.value})}/></label>
          <label>Thumbnail URL<input value={form.thumbnailUrl} onChange={e=>setForm({...form,thumbnailUrl:e.target.value})}/></label>
          <label>Daypart / schedule name<input value={form.daypart} onChange={e=>setForm({...form,daypart:e.target.value})} placeholder="Breakfast Menu"/></label>
          <label>Available from<input type="time" value={form.availableFrom} onChange={e=>setForm({...form,availableFrom:e.target.value})}/></label>
          <label>Available until<input type="time" value={form.availableTo} onChange={e=>setForm({...form,availableTo:e.target.value})}/></label>
          <label>Packaging SKU (takeout/delivery)<input value={form.packagingSku} onChange={e=>setForm({...form,packagingSku:e.target.value})} placeholder="Existing inventory SKU / ID"/></label>
          <label>Packaging quantity<input type="number" min="0" step="any" value={form.packagingQty} onChange={e=>setForm({...form,packagingQty:e.target.value})}/></label>
          <label>Scheduled price effective date<input type="date" value={form.effectiveDate} onChange={e=>setForm({...form,effectiveDate:e.target.value})}/></label>
          <label className="catalog-span">Description / kitchen notes<textarea rows="2" value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
          <label className="catalog-span">Allergen tags (comma-separated)<input value={Array.isArray(form.allergens)?form.allergens.join(", "):form.allergens} onChange={e=>setForm({...form,allergens:e.target.value})} placeholder="Gluten, dairy, egg"/></label>
        </div>
        <div className="ic-options"><label><input type="checkbox" checked={form.isMenuItem} onChange={e=>setForm({...form,isMenuItem:e.target.checked})}/> POS menu item</label><label><input type="checkbox" checked={form.active} onChange={e=>setForm({...form,active:e.target.checked})}/> Active</label><label><input type="checkbox" checked={form.outOfStock} onChange={e=>setForm({...form,outOfStock:e.target.checked})}/> 86 / out of stock</label></div>
        <div className="ic-form-actions"><button type="button" className="ic-secondary" onClick={()=>setShowForm(false)}>Cancel</button><button className="ic-primary" disabled={busy}><Save size={15}/>{busy?"Saving…":"Save master SKU"}</button></div>
      </form>}
      <div className="ic-list-panel"><div className="ic-list-heading"><div><h2>Master product catalog</h2><p>Inventory IDs and existing recipe links are preserved.</p></div><div className="ic-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name, SKU, category…"/></div></div>
        {loading?<p className="ic-empty">Loading catalog…</p>:<div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Product / SKU</th><th>POS category</th><th>Dine-in</th><th>Takeout</th><th>Delivery</th><th>Reporting / tax</th><th>Availability</th><th></th></tr></thead><tbody>{filtered.map(p=><tr key={p.id}><td><strong>{p.name}</strong><br/><small>{p.sku||p.id} · {p.shortName||"No kitchen label"}</small></td><td>{p.category||"Uncategorized"}{p.subcategory&&<><br/><small>{p.subcategory}</small></>}</td><td>{money(p.sellingPrice??p.price)}</td><td>{money(p.prices?.Takeout??p.sellingPrice??p.price)}</td><td>{money(p.prices?.["In-house Delivery"]??p.sellingPrice??p.price)}</td><td>{p.reportingClass||"Food"} · {p.taxClass||"VATable"}</td><td><span className={p.outOfStock||p.active===false?"ic-status inactive":"ic-status active"}>{p.outOfStock?"86 / Out":p.active===false?"Inactive":"Available"}</span></td><td><div className="ic-actions"><button title="Edit" onClick={()=>startEdit(p)}><Pencil size={14}/></button><button title="86 toggle" onClick={()=>toggleAvailability(p)}><Power size={14}/></button></div></td></tr>)}</tbody></table></div>}
      </div>
    </>}

    {tab==="categories"&&<div className="ic-list-panel"><div className="ic-list-heading"><div><h2>POS display hierarchy</h2><p>Fast-tap categories stay separate from ERP reporting classes on each SKU.</p></div></div>
      <form className="ic-form" onSubmit={e=>saveCatalogRecord(e,"category")}><div className="catalog-form-grid">
        <label>Category name *<input value={categoryForm.name} onChange={e=>setCategoryForm({...categoryForm,name:e.target.value})} placeholder="Burgers"/></label>
        <label>Parent category (optional)<select value={categoryForm.parent} onChange={e=>setCategoryForm({...categoryForm,parent:e.target.value})}><option value="">Top-level category</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Sort order<input type="number" value={categoryForm.sortOrder} onChange={e=>setCategoryForm({...categoryForm,sortOrder:e.target.value})}/></label>
        <label>Button color<input type="color" value={categoryForm.color} onChange={e=>setCategoryForm({...categoryForm,color:e.target.value})}/></label>
        <label>Daypart schedule<input value={categoryForm.daypart} onChange={e=>setCategoryForm({...categoryForm,daypart:e.target.value})} placeholder="Breakfast 07:00–10:00"/></label>
      </div><div className="ic-form-actions"><button className="ic-primary" disabled={busy}><Plus size={15}/>Save category</button></div></form>
      <div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Category</th><th>Parent</th><th>Order</th><th>Daypart</th></tr></thead><tbody>{categories.map(c=><tr key={c.id}><td><span style={{display:"inline-block",width:10,height:10,borderRadius:3,background:c.color,marginRight:8}}/>{c.name}</td><td>{categories.find(p=>p.id===c.parent)?.name||"—"}</td><td>{c.sortOrder}</td><td>{c.daypart||"All day"}</td></tr>)}{!categories.length&&<tr><td colSpan="4">No custom categories yet. Existing product categories remain available.</td></tr>}</tbody></table></div>
    </div>}

    {tab==="pricebooks"&&<div className="ic-list-panel"><div className="ic-list-heading"><div><h2>Channel price overrides</h2><p>Overrides reference the existing master SKU; no duplicate products are created.</p></div></div>
      <form className="ic-form" onSubmit={e=>saveCatalogRecord(e,"price_book")}><div className="catalog-form-grid">
        <label>Master product *<select value={priceForm.productId} onChange={e=>{const p=products.find(x=>x.id===e.target.value);setPriceForm({...priceForm,productId:e.target.value,price:p?.prices?.[priceForm.channel]??""});}}><option value="">Select product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} ({p.sku||p.id})</option>)}</select></label>
        <label>Sales channel<select value={priceForm.channel} onChange={e=>setPriceForm({...priceForm,channel:e.target.value,price:products.find(p=>p.id===priceForm.productId)?.prices?.[e.target.value]??""})}>{channels.map(c=><option key={c}>{c}</option>)}</select></label>
        <label>Override price (₱) *<input type="number" min="0" step=".01" value={priceForm.price} onChange={e=>setPriceForm({...priceForm,price:e.target.value})}/></label>
        <label>Effective date<input type="date" value={priceForm.effectiveDate} onChange={e=>setPriceForm({...priceForm,effectiveDate:e.target.value})}/></label>
      </div><div className="ic-form-actions"><button className="ic-primary" disabled={busy}><Plus size={15}/>Save price override</button></div></form>
      <div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Product</th><th>Channel</th><th>Price</th><th>Effective</th></tr></thead><tbody>{priceBooks.map(b=><tr key={b.id}><td>{products.find(p=>p.id===b.productId)?.name||b.productId}</td><td>{b.channel}</td><td>{money(b.price)}</td><td>{b.effectiveDate||"Immediate"}</td></tr>)}{!priceBooks.length&&<tr><td colSpan="4">No channel overrides saved.</td></tr>}</tbody></table></div>
    </div>}

    {tab==="modifiers"&&<div className="ic-list-panel"><div className="ic-list-heading"><div><h2>Modifier groups</h2><p>Configure required choices, optional extras, and recipe-linked additions.</p></div></div>
      <form className="ic-form" onSubmit={e=>saveCatalogRecord(e,"modifier_group")}><div className="catalog-form-grid">
        <label>Group name *<input value={modifierForm.name} onChange={e=>setModifierForm({...modifierForm,name:e.target.value})} placeholder="Paid Add-ons"/></label>
        <label>Minimum selections<input type="number" min="0" value={modifierForm.min} onChange={e=>setModifierForm({...modifierForm,min:e.target.value})}/></label>
        <label>Maximum selections<input type="number" min="0" value={modifierForm.max} onChange={e=>setModifierForm({...modifierForm,max:e.target.value})}/></label>
        <label>Prep station<input value={modifierForm.station} onChange={e=>setModifierForm({...modifierForm,station:e.target.value})} placeholder="grill_station"/></label>
        <label className="catalog-span">Options (one per line: Name | upcharge ₱ | ingredient ID)<textarea rows="4" value={modifierForm.options} onChange={e=>setModifierForm({...modifierForm,options:e.target.value})} placeholder={"No Pickles | 0 |\nExtra Patty | 45 | beef-patty-id\nExtra Cheese | 20 | cheese-id"}/></label>
      </div><label className="ic-options"><input type="checkbox" checked={modifierForm.required} onChange={e=>setModifierForm({...modifierForm,required:e.target.checked})}/> Required selection group</label><div className="ic-form-actions"><button className="ic-primary" disabled={busy}><Plus size={15}/>Save modifier group</button></div></form>
      <div className="ic-table-wrap"><table className="ic-table"><thead><tr><th>Group</th><th>Min / max</th><th>Options</th><th>Station</th></tr></thead><tbody>{modifierGroups.map(g=><tr key={g.id}><td>{g.name}</td><td>{g.min} / {g.max===0?"Unlimited":g.max}</td><td>{(g.options||[]).map(o=>o.name+" ("+money(o.price)+")").join(", ")}</td><td>{g.station||"Product default"}</td></tr>)}{!modifierGroups.length&&<tr><td colSpan="4">No modifier groups configured yet.</td></tr>}</tbody></table></div>
    </div>}
    <datalist id="catalog-categories">{categories.map(c=><option key={c.id} value={c.name}/>)}</datalist>
  </section>;
}
