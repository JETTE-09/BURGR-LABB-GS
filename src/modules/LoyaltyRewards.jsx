import React, { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, onSnapshot, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { DEFAULT_LOYALTY_CONFIG } from "../services/loyaltyRewards.js";
import { Award, Gift, TicketPercent, TrendingUp, Save, PlusCircle } from "lucide-react";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const money = n => "₱" + Number(n || 0).toFixed(2);
const dateValue = v => v?.toDate ? v.toDate().toLocaleDateString() : v ? new Date(v).toLocaleDateString() : "—";
const blankStamp = { name:"", target:"10", minimumSpend:"0", productIds:"", categories:"", stampsPerItem:true, maxPerOrder:"1", voucherDays:"30", status:"draft" };
const blankOffer = { name:"", trigger:"lapsed_30", days:"30", reward:"free_fries", validityDays:"14", channel:"in_app", status:"draft" };

export default function LoyaltyRewards({ guests = [], sales = [], loyalty = [] }) {
  const [config,setConfig] = useState(DEFAULT_LOYALTY_CONFIG);
  const [stampCards,setStampCards] = useState([]);
  const [vouchers,setVouchers] = useState([]);
  const [offers,setOffers] = useState([]);
  const [tab,setTab] = useState("points");
  const [stampForm,setStampForm] = useState(blankStamp);
  const [offerForm,setOfferForm] = useState(blankOffer);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [adjust,setAdjust] = useState({guestId:"",points:"",reason:""});
  const [activityFilter,setActivityFilter] = useState("all");

  useEffect(() => {
    const stops = [
      onSnapshot(doc(db,...ROOT,"loyalty","settings"),s=>setConfig({...DEFAULT_LOYALTY_CONFIG,...(s.exists()?s.data():{})}),e=>setError("Loyalty settings access error: "+(e.code||"unknown")+" — "+e.message)),
      onSnapshot(collection(db,...ROOT,"loyalty","settings","stampCampaigns"),s=>setStampCards(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Stamp campaigns: "+e.code+" — "+e.message)),
      onSnapshot(collection(db,...ROOT,"loyalty","settings","vouchers"),s=>setVouchers(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Loyalty vouchers: "+e.code+" — "+e.message)),
      onSnapshot(collection(db,...ROOT,"loyalty","settings","offers"),s=>setOffers(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Loyalty offers: "+e.code+" — "+e.message))
    ];
    return ()=>stops.forEach(stop=>stop());
  },[]);

  const completedSales = useMemo(()=>sales.filter(s=>s.status==="completed"),[sales]);
  const redeemed = vouchers.filter(v=>v.status==="redeemed").length;
  const expired = vouchers.filter(v=>v.status==="expired").length;
  const activePoints = guests.reduce((n,g)=>n+Math.max(0,Number(g.loyaltyPoints)||0),0);
  const estimatedLiability = activePoints * Math.max(0,Number(config.pesoPerPoint)||0);
  const filteredLedger = loyalty.filter(l=>activityFilter==="all" || (activityFilter==="earn" ? Number(l.change)>0 : Number(l.change)<0));

  async function run(action, success) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); setNotice(success); }
    catch(e) { setError(e.message || "Could not save loyalty settings."); }
    finally { setBusy(false); }
  }
  async function saveConfig(e) {
    e.preventDefault();
    const next = {...config, spendPerPoint:Number(config.spendPerPoint), pointsExpiryMonths:Number(config.pointsExpiryMonths), minimumRedeemPoints:Number(config.minimumRedeemPoints), maxRedeemPoints:Number(config.maxRedeemPoints), pesoPerPoint:Number(config.pesoPerPoint)};
    if (!(next.spendPerPoint>0) || !(next.pointsExpiryMonths>0) || next.minimumRedeemPoints<0 || next.maxRedeemPoints<0 || next.pesoPerPoint<0) return setError("Enter valid positive earn and expiry values; redemption limits cannot be negative.");
    await run(()=>setDoc(doc(db,...ROOT,"loyalty","settings"),{...next,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""},{merge:true}),"Loyalty rules saved. New completed orders will use these settings.");
  }
  async function saveStamp(e) {
    e.preventDefault();
    if(!stampForm.name.trim() || Number(stampForm.target)<2 || Number(stampForm.maxPerOrder)<1) return setError("Enter a campaign name, target of at least 2 stamps and a valid order cap.");
    const payload={...stampForm,target:Number(stampForm.target),minimumSpend:Number(stampForm.minimumSpend),productIds:stampForm.productIds.split(",").map(x=>x.trim()).filter(Boolean),categories:stampForm.categories.split(",").map(x=>x.trim()).filter(Boolean),maxPerOrder:Number(stampForm.maxPerOrder),voucherDays:Number(stampForm.voucherDays),createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""};
    await run(()=>addDoc(collection(db,...ROOT,"loyalty","settings","stampCampaigns"),payload),"Stamp campaign created.");
    setStampForm(blankStamp);
  }
  async function saveOffer(e) {
    e.preventDefault();
    if(!offerForm.name.trim() || Number(offerForm.days)<1 || Number(offerForm.validityDays)<1) return setError("Enter an offer name and valid trigger/expiry days.");
    await run(()=>addDoc(collection(db,...ROOT,"loyalty","settings","offers"),{...offerForm,days:Number(offerForm.days),validityDays:Number(offerForm.validityDays),status:"draft",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""}),"Lifecycle offer saved as a draft. Delivery requires a connected messaging provider and scheduled worker.");
    setOfferForm(blankOffer);
  }
  async function adjustPoints(e) {
    e.preventDefault();
    const points=Number(adjust.points), guest=guests.find(g=>g.id===adjust.guestId);
    if(!guest || !Number.isInteger(points) || points===0 || !adjust.reason.trim()) return setError("Select a guest, enter a whole-number adjustment and provide a reason.");
    await run(async()=>{
      const ref=doc(db,...ROOT,"guests",guest.id);
      const {getDoc,runTransaction}=await import("firebase/firestore");
      await runTransaction(db,async tx=>{
        const snap=await tx.get(ref); if(!snap.exists()) throw new Error("Guest profile not found.");
        const before=Math.max(0,Number(snap.data().loyaltyPoints)||0),after=before+points;
        if(after<0) throw new Error("Points balance cannot be negative.");
        const ledger=doc(collection(db,...ROOT,"guests","loyalty","records"));
        tx.update(ref,{loyaltyPoints:after,updatedAt:serverTimestamp()});
        tx.set(ledger,{guestId:guest.id,guestName:guest.name||"",change:points,before,after,reason:adjust.reason.trim(),type:"manual_adjustment",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""});
      });
    },"Points adjustment recorded in the ledger.");
    setAdjust({guestId:"",points:"",reason:""});
  }
  async function toggleStatus(ref,item) {
    await run(()=>updateDoc(ref,{status:item.status==="active"?"paused":"active",updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}),"Campaign status updated.");
  }

  return <div className="ge-loyalty">
    <header className="ge-loyalty-head"><div><div className="eyebrow">CUSTOMER RETENTION</div><h2>Loyalty & Rewards</h2><p className="ge-note">Points, digital stamp campaigns, vouchers and lifecycle offers.</p></div></header>
    <div className="ge-loyalty-metrics">
      <div><Award/><small>Outstanding points</small><strong>{activePoints.toLocaleString()}</strong></div>
      <div><TrendingUp/><small>Estimated liability</small><strong>{money(estimatedLiability)}</strong></div>
      <div><Gift/><small>Vouchers redeemed</small><strong>{redeemed}</strong></div>
      <div><TicketPercent/><small>Completed orders</small><strong>{completedSales.length}</strong></div>
    </div>
    {error&&<div className="ge-alert error">{error}</div>}{notice&&<div className="ge-alert success">{notice}</div>}
    <nav className="ge-loyalty-tabs">{[["points","Points & rules"],["stamps","Digital stamp cards"],["offers","Comeback offers"],["vouchers","Vouchers & activity"]].map(([id,label])=><button type="button" className={tab===id?"active":""} onClick={()=>setTab(id)} key={id}>{label}</button>)}</nav>
    {tab==="points"&&<div className="ge-grid">
      <form className="ge-panel" onSubmit={saveConfig}><h3>Points earn & redemption rules</h3>
        <label className="ge-check"><input type="checkbox" checked={config.enabled!==false} onChange={e=>setConfig({...config,enabled:e.target.checked})}/> Enable points earning</label>
        <label>Base spend ratio (₱ per point)<input type="number" min="1" step="1" value={config.spendPerPoint} onChange={e=>setConfig({...config,spendPerPoint:e.target.value})}/></label>
        <label>Points expiry (months)<input type="number" min="1" max="60" value={config.pointsExpiryMonths} onChange={e=>setConfig({...config,pointsExpiryMonths:e.target.value})}/></label>
        <label>Value per point (₱)<input type="number" min="0" step=".01" value={config.pesoPerPoint} onChange={e=>setConfig({...config,pesoPerPoint:e.target.value})}/></label>
        <label>Minimum points to redeem<input type="number" min="0" value={config.minimumRedeemPoints} onChange={e=>setConfig({...config,minimumRedeemPoints:e.target.value})}/></label>
        <label>Maximum points per transaction (0 = no cap)<input type="number" min="0" value={config.maxRedeemPoints} onChange={e=>setConfig({...config,maxRedeemPoints:e.target.value})}/></label>
        <label>Channel earning multipliers (Dine-in / Takeout / Delivery)<div className="ge-row">{["dine_in","takeout","delivery"].map(k=><span key={k}>{k.replace("_"," ")}<input type="number" min="0" step=".1" value={config.channelMultipliers?.[k]??1} onChange={e=>setConfig({...config,channelMultipliers:{...config.channelMultipliers,[k]:Number(e.target.value)}})}/></span>)}</div></label>
        <label className="ge-check"><input type="checkbox" checked={config.stackWithPromotions===true} onChange={e=>setConfig({...config,stackWithPromotions:e.target.checked})}/> Allow stacking with promotions</label>
        <label className="ge-check"><input type="checkbox" checked={config.stackWithSeniorPwd===true} onChange={e=>setConfig({...config,stackWithSeniorPwd:e.target.checked})}/> Allow stacking with Senior / PWD discounts</label>
        <p className="ge-note">Earn basis is net merchandise subtotal after discounts; tax and delivery fees are excluded. Existing default remains 1 point per ₱100 until changed.</p>
        <button className="ge-primary" disabled={busy}><Save size={15}/> Save points rules</button>
      </form>
      <div className="ge-panel"><h3>Manager-controlled adjustment</h3>
        <form onSubmit={adjustPoints}>
          <label>Guest<select required value={adjust.guestId} onChange={e=>setAdjust({...adjust,guestId:e.target.value})}><option value="">Select guest</option>{guests.map(g=><option key={g.id} value={g.id}>{g.name} · {g.loyaltyPoints||0} pts</option>)}</select></label>
          <label>Points change<input type="number" step="1" required value={adjust.points} onChange={e=>setAdjust({...adjust,points:e.target.value})}/></label>
          <label>Reason<input required value={adjust.reason} onChange={e=>setAdjust({...adjust,reason:e.target.value})}/></label>
          <button className="ge-primary" disabled={busy}>Record adjustment</button>
        </form>
        <p className="ge-note">All changes are written to the loyalty ledger with the acting account and reason. A secure manager-PIN verification service is not yet configured, so restrict this action through staff permissions.</p>
      </div>
    </div>}
    {tab==="stamps"&&<div className="ge-grid">
      <form className="ge-panel" onSubmit={saveStamp}><h3><PlusCircle size={17}/> New stamp campaign</h3>
        <label>Campaign name<input required value={stampForm.name} onChange={e=>setStampForm({...stampForm,name:e.target.value})}/></label>
        <label>Stamps required<input type="number" min="2" value={stampForm.target} onChange={e=>setStampForm({...stampForm,target:e.target.value})}/></label>
        <label>Qualifying product IDs (comma-separated)<input value={stampForm.productIds} onChange={e=>setStampForm({...stampForm,productIds:e.target.value})} placeholder="SKU IDs; blank = any"/></label>
        <label>Qualifying categories (comma-separated)<input value={stampForm.categories} onChange={e=>setStampForm({...stampForm,categories:e.target.value})} placeholder="Burgers, Shakes"/></label>
        <label>Minimum qualifying spend (₱)<input type="number" min="0" value={stampForm.minimumSpend} onChange={e=>setStampForm({...stampForm,minimumSpend:e.target.value})}/></label>
        <label>Maximum stamps per order<input type="number" min="1" value={stampForm.maxPerOrder} onChange={e=>setStampForm({...stampForm,maxPerOrder:e.target.value})}/></label>
        <label>Reward voucher validity (days)<input type="number" min="1" value={stampForm.voucherDays} onChange={e=>setStampForm({...stampForm,voucherDays:e.target.value})}/></label>
        <button className="ge-primary" disabled={busy}>Save stamp campaign</button>
      </form>
      <div className="ge-panel"><h3>Active stamp campaigns</h3>{stampCards.length===0?<p className="ge-empty">No stamp campaigns yet.</p>:stampCards.map(c=><article className="ge-record" key={c.id}><div><strong>{c.name}</strong><small>{c.target} stamps · {c.categories?.join(", ")||"All categories"} · max {c.maxPerOrder}/order</small><small>{c.status}</small></div><button type="button" onClick={()=>toggleStatus(doc(db,...ROOT,"loyalty","settings","stampCampaigns",c.id),c)}>{c.status==="active"?"Pause":"Activate"}</button></article>)}</div>
    </div>}
    {tab==="offers"&&<div className="ge-grid">
      <form className="ge-panel" onSubmit={saveOffer}><h3>Lifecycle / win-back offer</h3>
        <label>Offer name<input required value={offerForm.name} onChange={e=>setOfferForm({...offerForm,name:e.target.value})}/></label>
        <label>Trigger<select value={offerForm.trigger} onChange={e=>setOfferForm({...offerForm,trigger:e.target.value})}><option value="lapsed_30">Lapsed guest (30+ days)</option><option value="first_to_second">First-to-second visit</option><option value="birthday">Birthday reward</option><option value="anniversary">Guest anniversary</option><option value="points_expiring">Points expiring soon</option><option value="stamp_near_miss">One stamp from reward</option></select></label>
        <label>Trigger days<input type="number" min="1" value={offerForm.days} onChange={e=>setOfferForm({...offerForm,days:e.target.value})}/></label>
        <label>Reward type<select value={offerForm.reward} onChange={e=>setOfferForm({...offerForm,reward:e.target.value})}><option value="free_fries">Free fries with burger</option><option value="peso_discount">Peso discount</option><option value="free_item">Free menu item</option><option value="bonus_points">Bonus points</option></select></label>
        <label>Voucher validity (days)<input type="number" min="1" value={offerForm.validityDays} onChange={e=>setOfferForm({...offerForm,validityDays:e.target.value})}/></label>
        <label>Delivery channel<select value={offerForm.channel} onChange={e=>setOfferForm({...offerForm,channel:e.target.value})}><option value="in_app">In-app voucher queue</option><option value="sms">SMS (provider required)</option><option value="email">Email (provider required)</option><option value="messenger">Messenger (provider required)</option><option value="whatsapp">WhatsApp (provider required)</option></select></label>
        <button className="ge-primary" disabled={busy}>Save offer draft</button>
        <p className="ge-note">Draft triggers are stored for the scheduled automation phase. Messaging and scheduled execution are not active without a server-side scheduler and connected channel.</p>
      </form>
      <div className="ge-panel"><h3>Configured offers</h3>{offers.length===0?<p className="ge-empty">No lifecycle offers yet.</p>:offers.map(o=><article className="ge-record" key={o.id}><div><strong>{o.name}</strong><small>{o.trigger} · {o.channel} · {o.status}</small></div><button type="button" onClick={()=>toggleStatus(doc(db,...ROOT,"loyalty","settings","offers",o.id),o)}>{o.status==="active"?"Pause":"Activate"}</button></article>)}</div>
    </div>}
    {tab==="vouchers"&&<div className="ge-grid">
      <div className="ge-panel"><h3>Voucher register</h3><p className="ge-note">Single-use voucher register; vouchers are created by the stamp and offer automation services.</p>{vouchers.length===0?<p className="ge-empty">No vouchers issued yet.</p>:vouchers.map(v=><article className="ge-record" key={v.id}><div><strong>{v.code||v.id}</strong><small>{v.guestName||v.guestId} · {v.reward||"Reward"} · expires {dateValue(v.expiresAt)}</small></div><span className={"ge-status "+(v.status||"issued")}>{v.status||"issued"}</span></article>)}</div>
      <div className="ge-panel"><h3>Campaign performance</h3><div className="ge-record"><span>Voucher redemption rate</span><strong>{vouchers.length?Math.round(redeemed/vouchers.length*100):0}%</strong></div><div className="ge-record"><span>Expired / breakage</span><strong>{expired}</strong></div><div className="ge-record"><span>Completed linked orders</span><strong>{completedSales.filter(s=>s.guestId).length}</strong></div><div className="ge-record"><span>Ledger entries</span><strong>{loyalty.length}</strong></div><label>Activity filter<select value={activityFilter} onChange={e=>setActivityFilter(e.target.value)}><option value="all">All entries</option><option value="earn">Earned</option><option value="burn">Redeemed / adjusted down</option></select></label>{filteredLedger.slice(0,30).map(l=><article className="ge-record" key={l.id}><div><strong>{l.guestName||l.guestId}</strong><small>{l.reason||l.type||"Loyalty entry"}</small></div><b>{Number(l.change)>0?"+":""}{l.change} pts</b></article>)}</div>
    </div>}
  </div>;
}
