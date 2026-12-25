import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { collection, doc, onSnapshot } from "firebase/firestore";
import { createPosOrderTransaction } from "../services/posOrderTransactions.js";
import { calculateOrderPromotions } from "../services/promotionEngine.js";
import { Search, ShoppingBag, UserRound, Pause, Split, Printer, LockKeyhole, Plus, Minus, X, AlertTriangle, ChefHat } from "lucide-react";
import "./point-of-sale.css";

const STORE = STORE_ID;
const CHANNELS = ["Dine-In", "Takeout", "Pickup", "In-House Delivery", "GrabFood", "Foodpanda"];
const money = n => "₱" + Number(n || 0).toFixed(2);
const channelKey = channel => channel === "Takeout" || channel === "Pickup" ? "Takeout" : channel === "In-House Delivery" ? "In-house Delivery" : channel;
const productPrice = (p, channel) => {
  const key = channelKey(channel), today = new Date().toISOString().slice(0, 10);
  const schedules = Array.isArray(p.priceSchedules) ? p.priceSchedules : [];
  const scheduled = schedules.filter(x => x.channel === key && x.effectiveDate && x.effectiveDate <= today).sort((a,b) => String(b.effectiveDate).localeCompare(String(a.effectiveDate)))[0];
  const amount = Number(scheduled?.price ?? p.prices?.[key] ?? p.sellingPrice ?? p.price ?? 0);
  return Number.isFinite(amount) && amount >= 0 ? amount : 0;
};
const groupsFor = p => Array.isArray(p.modifierGroups) ? p.modifierGroups : Array.isArray(p.modifiers) ? p.modifiers : [];
const addOnGroupsFor = p => Array.isArray(p.addOnGroups) ? p.addOnGroups : Array.isArray(p.addOns) ? p.addOns : [];
const optionsFor = g => Array.isArray(g.options) ? g.options : Array.isArray(g.choices) ? g.choices : [];

export default function PointOfSale() {
  const [products,setProducts]=useState([]), [guests,setGuests]=useState([]), [tables,setTables]=useState([]), [promotions,setPromotions]=useState([]);
  const [loading,setLoading]=useState(true), [error,setError]=useState("");
  const [channel,setChannel]=useState("Dine-In"), [search,setSearch]=useState(""), [category,setCategory]=useState("Burgers");
  const [availableOnly,setAvailableOnly]=useState(false), [cart,setCart]=useState([]), [selected,setSelected]=useState(null);
  const [modalQty,setModalQty]=useState(1), [choices,setChoices]=useState({}), [extras,setExtras]=useState({});
  const [removals,setRemovals]=useState([]), [kitchenNote,setKitchenNote]=useState(""), [allergy,setAllergy]=useState(false);
  const [customer,setCustomer]=useState(""), [context,setContext]=useState(""), [table,setTable]=useState("");
  const [guestId,setGuestId]=useState(""), [guestSearch,setGuestSearch]=useState(""), [showGuests,setShowGuests]=useState(false);
  const [parked,setParked]=useState(()=>{try{return JSON.parse(localStorage.getItem("burgr-new-pos-parked")||"[]")}catch{return[]}});
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState("");
  const [showPayment,setShowPayment]=useState(false), [paymentType,setPaymentType]=useState("cash");
  const [paymentAmount,setPaymentAmount]=useState(""), [paymentReference,setPaymentReference]=useState("");
  const [cardNetwork,setCardNetwork]=useState("Visa"), [cardLast4,setCardLast4]=useState(""), [cardApproval,setCardApproval]=useState("");
  const [platformOrderId,setPlatformOrderId]=useState(""), [houseAccountId,setHouseAccountId]=useState("");

  useEffect(()=>{
    const stops=[
      onSnapshot(collection(db,"stores",STORE,"inventory"),snap=>{
        const all=snap.docs.map(d=>({id:d.id,...d.data()}));
        const raw=new Map(all.filter(x=>x.recordType==="raw_material").map(x=>[x.id,x]));
        setProducts(all.filter(p=>p.isMenuItem===true&&p.active!==false&&(p.name||p.productName||p.title)).map(p=>{
          let available=null;
          if(p.stockMode==="stocked") available=Number(p.stockOnHand||0);
          else if(Array.isArray(p.recipe)&&p.recipe.length) available=Math.min(...p.recipe.map(line=>{const m=raw.get(line.ingredientId);return m?Math.floor(Number(m.stockOnHand||0)/Number(line.quantity||1)):0}));
          else available=0;
          return {...p,name:p.name||p.productName||p.title,category:p.category||p.categoryName||"Other",available,price:productPrice(p,channel)};
        }));
        setLoading(false);
      },e=>{setError("Menu access: "+e.message);setLoading(false)}),
      onSnapshot(collection(db,"stores",STORE,"guests"),snap=>setGuests(snap.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Customer access: "+e.message)),
      onSnapshot(collection(db,"stores",STORE,"guests","tables","records"),snap=>setTables(snap.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Table access: "+e.message)),
      onSnapshot(collection(db,"stores",STORE,"promotions"),snap=>setPromotions(snap.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Promotion access: "+e.message))
    ];
    return ()=>stops.forEach(stop=>stop());
  },[channel]);
  useEffect(()=>{try{localStorage.setItem("burgr-new-pos-parked",JSON.stringify(parked))}catch{}},[parked]);

  const categories=useMemo(()=>["Burgers","Fries","Combos","Sides","Drinks & Shakes","Add-Ons","Desserts","Merchandise",...new Set(products.map(p=>p.category))].filter((x,i,a)=>a.indexOf(x)===i),[products]);
  const visible=useMemo(()=>products.filter(p=>(category==="All"||p.category.toLowerCase()===category.toLowerCase())&&(!search||p.name.toLowerCase().includes(search.toLowerCase()))&&(!availableOnly||(!p.outOfStock&&p.available>0))),[products,category,search,availableOnly]);
  const subtotal=cart.reduce((s,x)=>s+x.unitPrice*x.quantity,0);
  const promotionPreview=useMemo(()=>calculateOrderPromotions(subtotal,promotions,[],new Date(),{channel,items:cart.map(line=>({id:line.id,category:line.category,price:line.unitPrice,quantity:line.quantity}))}),[subtotal,promotions,channel,cart]);
  const estimatedTotal=Math.max(0,Number((subtotal-promotionPreview.discountAmount).toFixed(2)));
  const modalDelta=selected?Object.values(extras).reduce((s,x)=>s+Number(x.price||0)*x.quantity,0):0;
  const modalTotal=selected?(productPrice(selected,channel)+Object.values(choices).reduce((s,x)=>s+Number(x.priceDelta||0),0)+modalDelta)*modalQty:0;

  function openProduct(p,line=null){
    setSelected(p);setModalQty(line?.quantity||1);setChoices(line?.choices||{});setExtras(line?.extras||{});
    setRemovals(line?.removals||[]);setKitchenNote(line?.kitchenNote||"");setAllergy(!!line?.allergy);
  }
  function addConfigured(){
    const groups=groupsFor(selected);
    const missing=groups.filter(g=>g.required&&!choices[g.id||g.name]);
    if(missing.length){setNotice("Choose required option: "+(missing[0].name||"Required choice"));return}
    const line={lineId:selected.editLineId||crypto.randomUUID(),id:selected.id,name:selected.name,category:selected.category,quantity:modalQty,unitPrice:productPrice(selected,channel)+Object.values(choices).reduce((s,x)=>s+Number(x.priceDelta||0),0)+modalDelta,basePrice:productPrice(selected,channel),choices,extras,removals,kitchenNote,allergy,status:"draft",channel};
    setCart(old=>selected.editLineId?old.map(x=>x.lineId===selected.editLineId?line:x):[...old,line]);
    setSelected(null);setNotice("");
  }
  function changeChannel(next){
    const changes=cart.some(line=>line.channel!==next&&Math.abs(productPrice(products.find(p=>p.id===line.id)||{},next)-line.basePrice)>.001);
    if(changes&&!window.confirm("Changing channel may change item prices and packaging rules. Continue?"))return;
    setChannel(next);setCart(old=>old.map(line=>({...line,channel:next,basePrice:productPrice(products.find(p=>p.id===line.id)||{},next),unitPrice:productPrice(products.find(p=>p.id===line.id)||{},next)+Object.values(line.choices||{}).reduce((s,x)=>s+Number(x.priceDelta||0),0)+Object.values(line.extras||{}).reduce((s,x)=>s+Number(x.price||0)*x.quantity,0)})));
  }
  function parkOrder(){
    if(!cart.length)return;
    setParked(old=>[{id:crypto.randomUUID(),cart,channel,customer,table,context,guestId,at:new Date().toISOString()},...old]);
    setCart([]);setCustomer("");setTable("");setContext("");setGuestId("");setNotice("Order parked on this terminal.");
  }
  function resumeOrder(item){
    if(cart.length&&!window.confirm("Replace the current check with this parked order?"))return;
    setCart(item.cart||[]);setChannel(item.channel||"Dine-In");setCustomer(item.customer||"");setTable(item.table||"");setContext(item.context||"");setGuestId(item.guestId||"");
    setParked(old=>old.filter(x=>x.id!==item.id));
  }
  async function fireToKitchen(payment=null){
    if(!cart.length||busy)return false;
    setBusy(true);setError("");setNotice("");
    try{
      const user=auth.currentUser;
      if(!user)throw new Error("Your session has expired. Sign in again.");
      const result=await createPosOrderTransaction({
        db,store:STORE,actorUid:user.uid,cart,channel,
        customerName:customer,guestId,
        tableNumber:table,queueReference:context,payment
      });
      setCart([]);
      setShowPayment(false);
      setNotice((payment?"Paid and sent to kitchen · ":"Sent to kitchen · ")+result.orderNumber+" · "+money(result.total)+(result.changeDue>0?" · Change "+money(result.changeDue):""));
      return true;
    }catch(e){setError((payment?"Payment failed: ":"Could not send order: ")+e.message);return false}
    finally{setBusy(false)}
  }
  async function takePayment(event){
    event.preventDefault();
    await fireToKitchen({
      type:paymentType,amount:Number(paymentAmount),
      referenceNumber:paymentReference,network:cardNetwork,last4:cardLast4,
      approvalCode:cardApproval,platformOrderId,accountId:houseAccountId
    });
  }
  const activeGuest=guests.find(g=>g.id===guestId);

  return <div className="np-workspace">
    <header className="np-top">
      <div className="np-channel">{CHANNELS.map(c=><button key={c} className={channel===c?"active":""} onClick={()=>changeChannel(c)}>{c}</button>)}</div>
      <div className="np-context">
        {channel==="Dine-In"?<><select value={table} onChange={e=>setTable(e.target.value)}><option value="">Select table</option>{tables.map(t=><option key={t.id} value={t.name||t.id}>{t.name||t.id}</option>)}</select><input aria-label="Pax" placeholder="Pax" inputMode="numeric"/></>:<input value={context} onChange={e=>setContext(e.target.value)} placeholder={channel==="In-House Delivery"?"Delivery address / rider":channel==="GrabFood"||channel==="Foodpanda"?"External order reference":"Queue / buzzer / guest name"}/>}
        <button className="np-guest-button" onClick={()=>setShowGuests(v=>!v)}><UserRound size={16}/>{activeGuest?.name||"Customer / House Account"}</button>
        {showGuests&&<div className="np-guest-pop"><input value={guestSearch} onChange={e=>setGuestSearch(e.target.value)} placeholder="Find customer"/>{guests.filter(g=>(g.name||g.fullName||"").toLowerCase().includes(guestSearch.toLowerCase())||(g.phone||"").includes(guestSearch)).slice(0,8).map(g=><button key={g.id} onClick={()=>{setGuestId(g.id);setCustomer(g.name||g.fullName||"");setShowGuests(false)}}>{g.name||g.fullName||"Guest"} · {g.phone||"No phone"}</button>)}</div>}
      </div>
      <div className="np-utilities"><button onClick={()=>setNotice(parked.length+" parked order(s) on this terminal")}><Pause size={15}/> Parked ({parked.length})</button><button onClick={()=>setNotice("Split check workflow is not enabled yet.")}><Split size={15}/> Split</button><button onClick={()=>window.print()}><Printer size={15}/> Reprint</button><span><LockKeyhole size={14}/> Shift status unavailable</span></div>
    </header>
    <div className="np-body">
      <section className="np-catalog">
        <div className="np-catalog-tools"><div className="np-categories">{categories.map(c=><button key={c} className={category===c?"active":""} onClick={()=>setCategory(c)}>{c}</button>)}<button className={category==="All"?"active":""} onClick={()=>setCategory("All")}>All</button></div><div className="np-search"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search menu"/></div><label className="np-available"><input type="checkbox" checked={availableOnly} onChange={e=>setAvailableOnly(e.target.checked)}/>Available only</label></div>
        {activeGuest&&<div className="np-continuity">Customer linked · {activeGuest.allergies||activeGuest.dietaryNotes||"No dietary notes recorded"}</div>}
        {loading?<div className="np-empty">Loading live menu…</div>:<div className="np-products">{visible.map(p=><button key={p.id} className={"np-product "+(p.outOfStock||p.available===0?"sold-out":"")} disabled={p.outOfStock||p.available===0} onClick={()=>openProduct(p)}><span>{p.name}</span><small>{p.kitchenLabel||p.shortName||p.category}</small><strong>{money(productPrice(p,channel))}</strong><em>{p.outOfStock||p.available===0?"86 / unavailable":p.available!==null&&p.available<=3?"Low stock · "+p.available:"Customize on select"}</em></button>)}</div>}
      </section>
      <aside className="np-check">
        <div className="np-check-head"><div><small>ACTIVE CHECK</small><h2>{table?"Table "+table:context||"New Order"}</h2><span>{auth.currentUser?.email||"Current cashier"} · {cart.reduce((n,x)=>n+x.quantity,0)} items</span></div><button onClick={()=>{if(cart.length&&window.confirm("Clear this check?"))setCart([])}}>Clear</button></div>
        <div className="np-lines">{cart.map(line=><article key={line.lineId} className="np-line"><button className="np-line-main" onClick={()=>openProduct({...products.find(p=>p.id===line.id),editLineId:line.lineId},line)}><strong>{line.quantity}× {line.name}</strong><span>{Object.values(line.choices||{}).map(x=>x.label||x.name).join(" · ")} {Object.entries(line.extras||{}).filter(([,v])=>v.quantity).map(([k,v])=>v.quantity+"× "+k).join(" · ")}</span><small>{line.removals?.map(x=>"No "+x).join(" · ")} {line.kitchenNote}</small></button><b>{money(line.unitPrice*line.quantity)}</b><div className="np-line-actions"><button onClick={()=>setCart(old=>old.map(x=>x.lineId===line.lineId?{...x,quantity:Math.max(1,x.quantity-1)}:x))}><Minus size={14}/></button><button onClick={()=>setCart(old=>old.map(x=>x.lineId===line.lineId?{...x,quantity:x.quantity+1}:x))}><Plus size={14}/></button><button onClick={()=>setCart(old=>old.filter(x=>x.lineId!==line.lineId))}><X size={14}/></button></div><small className="np-draft">DRAFT</small></article>)}</div>
        <div className="np-total"><div><span>Subtotal</span><b>{money(subtotal)}</b></div><div><span>Eligible promotions</span><b>−{money(promotionPreview.discountAmount)}</b></div><div><span>Tax</span><span>Not configured</span></div><div className="np-grand"><span>Estimated total before tax</span><strong>{money(estimatedTotal)}</strong></div></div>
        <div className="np-check-actions"><button className="np-secondary" onClick={parkOrder} disabled={!cart.length}>Park check</button><button className="np-primary" onClick={()=>fireToKitchen()} disabled={!cart.length||busy}><ChefHat size={17}/>{busy?"Sending…":"Fire to Kitchen"}</button><button className="np-pay" onClick={()=>{setPaymentAmount(estimatedTotal.toFixed(2));setShowPayment(true)}} disabled={!cart.length||busy}>Pay / Checkout</button></div>
      </aside>
    </div>
    {parked.length>0&&<div className="np-parked"><b>Parked checks</b>{parked.map(p=><button key={p.id} onClick={()=>resumeOrder(p)}>{p.table||p.context||"Order"} · {money((p.cart||[]).reduce((s,x)=>s+x.unitPrice*x.quantity,0))} · Resume</button>)}</div>}
    {(notice||error)&&<div className={error?"np-alert error":"np-alert"}>{error||notice}<button onClick={()=>{setError("");setNotice("")}}>Dismiss</button></div>}
    {showPayment&&<div className="np-modal-backdrop" onMouseDown={e=>e.target===e.currentTarget&&!busy&&setShowPayment(false)}><form className="np-modal" onSubmit={takePayment}>
      <header><div><small>POS PAYMENT</small><h2>Collect payment</h2></div><button type="button" className="np-close" onClick={()=>setShowPayment(false)} disabled={busy}><X size={16}/></button></header>
      <div className="np-modal-content">
        <div className="np-payment-summary"><span>Order total</span><strong>{money(estimatedTotal)}</strong><small>Promotion discounts are applied. Tax is not configured.</small></div>
        <div className="np-payment-grid">
          <label>Payment method<select value={paymentType} onChange={e=>setPaymentType(e.target.value)}><option value="cash">Cash</option><option value="gcash">GCash</option><option value="maya">Maya</option><option value="qrph">QR Ph</option><option value="card">Card</option><option value="grabfood">GrabFood</option><option value="foodpanda">Foodpanda</option><option value="house_account">House account</option><option value="gift_certificate">Gift certificate</option><option value="loyalty_points">Loyalty points</option><option value="store_credit">Store credit</option></select></label>
          <label>{paymentType==="cash"?"Cash received":"Amount"}<input required type="number" min={paymentType==="cash"?estimatedTotal:"0.01"} step="0.01" value={paymentAmount} onChange={e=>setPaymentAmount(e.target.value)}/></label>
          {["gcash","maya","qrph"].includes(paymentType)&&<label>Payment reference<input required value={paymentReference} onChange={e=>setPaymentReference(e.target.value)} placeholder="Enter provider reference"/></label>}
          {paymentType==="card"&&<><label>Card network<select value={cardNetwork} onChange={e=>setCardNetwork(e.target.value)}><option>Visa</option><option>Mastercard</option><option>JCB</option><option>American Express</option></select></label><label>Last 4 digits<input required inputMode="numeric" maxLength={4} value={cardLast4} onChange={e=>setCardLast4(e.target.value.replace(/\D/g,"").slice(0,4))}/></label><label>Approval code<input required value={cardApproval} onChange={e=>setCardApproval(e.target.value)}/></label></>}
          {["grabfood","foodpanda"].includes(paymentType)&&<label>Platform order reference<input required value={platformOrderId} onChange={e=>setPlatformOrderId(e.target.value)}/></label>}
          {paymentType==="house_account"&&<label>House account ID<input required value={houseAccountId} onChange={e=>setHouseAccountId(e.target.value)}/></label>}
          {["gift_certificate","loyalty_points","store_credit"].includes(paymentType)&&<label>Redemption reference<input value={paymentReference} onChange={e=>setPaymentReference(e.target.value)} placeholder="Voucher / redemption reference"/></label>}
        </div>
        {paymentType==="cash"&&<div className="np-payment-change"><span>Change due</span><strong>{money(Math.max(0,Number(paymentAmount||0)-estimatedTotal))}</strong></div>}
        <p className="np-payment-note">This records the tender and links it to the new Sales order. External wallet/card settlement is not processed by this screen; enter the confirmed provider reference.</p>
      </div>
      <footer><div><small>TOTAL TO APPLY</small><strong>{money(estimatedTotal)}</strong></div><button type="button" onClick={()=>setShowPayment(false)} disabled={busy}>Cancel</button><button className="np-primary" type="submit" disabled={busy}>{busy?"Recording…":"Record payment & send"}</button></footer>
    </form></div>}
    {selected&&<div className="np-modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null)}}><section className="np-modal" role="dialog" aria-modal="true" aria-label={"Customize "+selected.name}>
      <header><div><small>MODIFIERS & OPTIONS</small><h2>{selected.name}</h2><b>{money(productPrice(selected,channel))} · {channel}</b></div><div className="np-modal-qty"><button onClick={()=>setModalQty(v=>Math.max(1,v-1))}><Minus/></button><strong>{modalQty}</strong><button onClick={()=>setModalQty(v=>v+1)}><Plus/></button></div><button className="np-close" onClick={()=>setSelected(null)}><X/></button></header>
      <div className="np-modal-content">
        {groupsFor(selected).map((g,i)=><section className="np-rule" key={g.id||g.name||i}><h3>{g.name||"Choices"} {g.required&&<em>Required</em>}</h3><div>{optionsFor(g).map((o,j)=>{const key=g.id||g.name, value=choices[key];return <button key={o.id||o.name||j} className={(value?.name||value?.label)===(o.name||o.label)?"chosen":""} onClick={()=>setChoices(v=>({...v,[key]:{name:o.name||o.label,label:o.label||o.name,priceDelta:Number(o.priceDelta??o.price??0)}}))}>{o.name||o.label||"Option"}{Number(o.priceDelta??o.price)>0?" +"+money(o.priceDelta??o.price):""}</button>})}</div></section>)}
        {groupsFor(selected).length===0&&<div className="np-empty">No modifier groups are configured for this menu item yet.</div>}
        {addOnGroupsFor(selected).map((g,i)=><section className="np-rule" key={g.id||g.name||i}><h3>{g.name||"Add-ons"}</h3><div>{optionsFor(g).map((o,j)=>{const name=o.name||o.label||"Extra", current=extras[name]?.quantity||0, price=Number(o.price??o.priceDelta??0);return <div className="np-addon" key={o.id||name}><span>{name} <small>+{money(price)}</small></span><button onClick={()=>setExtras(v=>({...v,[name]:{price,quantity:Math.max(0,current-1)}}))}>−</button><b>{current}</b><button onClick={()=>setExtras(v=>({...v,[name]:{price,quantity:current+1}}))}>+</button></div>})}</div></section>)}

        <section className="np-rule"><h3>Removals & prep notes</h3><div>{["Onions","Pickles","Sauce","Lettuce","Tomato"].map(x=><button key={x} className={removals.includes(x)?"chosen":""} onClick={()=>setRemovals(v=>v.includes(x)?v.filter(a=>a!==x):[...v,x])}>No {x}</button>)}</div><label className="np-note"><input type="checkbox" checked={allergy} onChange={e=>setAllergy(e.target.checked)}/> Allergy / dietary warning</label><textarea value={kitchenNote} onChange={e=>setKitchenNote(e.target.value)} placeholder="Kitchen note / special preparation"/></section>
      </div>
      <footer><div><small>ITEM SUBTOTAL</small><strong>{money(modalTotal)}</strong></div><button onClick={()=>{const combo=products.find(p=>p.id===selected.comboUpgradeProductId||p.id===selected.comboProductId);if(combo){setSelected(combo);setChoices({});setExtras({})}else setNotice("No combo upgrade is configured for this item.")}}>Make It a Meal</button><button className="np-primary" onClick={addConfigured}>Add to Check</button></footer>
    </section></div>}
  </div>;
}
