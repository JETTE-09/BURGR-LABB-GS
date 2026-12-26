import React, { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { resolveGuestMembershipTier } from "../services/guestMembershipTier.js";
import { Award, Gift, Users, Activity, Search, Plus, Download, RefreshCw, ShieldAlert, ArrowUpRight, X } from "lucide-react";
import "./loyalty-command-center.css";

const STORE = STORE_ID;
const ROOT = STORE_ROOT;
const money = n => "₱" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateText = v => v?.toDate ? v.toDate().toLocaleString() : v ? new Date(v).toLocaleString() : "—";
const stampMillis = v => v?.toMillis ? v.toMillis() : v ? new Date(v).getTime() : 0;
const csv = rows => rows.map(row => row.map(v => '"' + String(v ?? "").replaceAll('"','""') + '"').join(",")).join("\n");

export default function LoyaltyRewards() {
  const [mode,setMode] = useState("program");
  const [scope,setScope] = useState("all");
  const [branch,setBranch] = useState("all");
  const [status,setStatus] = useState("all");
  const [query,setQuery] = useState("");
  const [settings,setSettings] = useState({enabled:true,spendPerPoint:100,pointsExpiryMonths:12,pesoPerPoint:1,minimumRedeemPoints:50,maxRedeemPoints:0,channelMultipliers:{dine_in:1,takeout:1,pickup:1,delivery:1,grabfood:0,foodpanda:0},excludedChannels:["grabfood","foodpanda"],tiers:[],stackWithPromotions:false});
  const [guests,setGuests] = useState([]);
  const [sales,setSales] = useState([]);
  const [ledger,setLedger] = useState([]);
  const [vouchers,setVouchers] = useState([]);
  const [stamps,setStamps] = useState([]);
  const [rewards,setRewards] = useState([]);
  const [selected,setSelected] = useState(null);
  const [showCreate,setShowCreate] = useState(false);
  const [form,setForm] = useState({name:"",kind:"sku",skuId:"",pointsRequired:"",channels:"dine_in,takeout,pickup,delivery",stockGuardrail:"",taxTreatment:"",startAt:"",endAt:"",description:""});
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);

  useEffect(() => {
    const watch = (ref, setter, label) => onSnapshot(ref, snap => setter(snap.docs.map(d => ({id:d.id,...d.data()}))), e => setError(label + ": " + (e.code || e.message)));
    const stops = [
      onSnapshot(doc(db,...ROOT,"loyalty","settings"),s=>setSettings(p=>({...p,...(s.exists()?s.data():{})})),e=>setError("Program settings: "+e.message)),
      watch(collection(db,...ROOT,"guests"),setGuests,"Members"),
      watch(collection(db,...ROOT,"sales"),setSales,"Sales"),
      watch(collection(db,...ROOT,"guests","loyalty","records"),setLedger,"Points ledger"),
      watch(collection(db,...ROOT,"loyalty","settings","vouchers"),setVouchers,"Vouchers"),
      watch(collection(db,...ROOT,"loyalty","settings","stampCampaigns"),setStamps,"Stamp campaigns"),
      watch(collection(db,...ROOT,"loyalty","settings","rewards"),setRewards,"Reward catalog")
    ];
    return () => stops.forEach(stop=>stop());
  },[]);

  const branches = useMemo(()=>["all",...new Set([...guests,...sales].map(x=>x.branchName||x.branchId).filter(Boolean))],[guests,sales]);
  const scopedSales = useMemo(()=>sales.filter(s=>(scope==="all" || String(s.channel||s.serviceType||"").toLowerCase().replaceAll("-","_")===scope) && (branch==="all" || (s.branchName||s.branchId)===branch)),[sales,scope,branch]);
  const memberRows = useMemo(()=>guests.filter(g=>{
    const hay=[g.name,g.phone,g.memberId,g.id].join(" ").toLowerCase();
    return (!query || hay.includes(query.toLowerCase())) && (branch==="all" || (g.branchName||g.branchId)===branch);
  }).sort((a,b)=>(b.loyaltyPoints||0)-(a.loyaltyPoints||0)),[guests,query,branch]);
  const filteredLedger = useMemo(()=>ledger.filter(l=>{
    const channel=String(l.channel||"").toLowerCase().replaceAll("-","_");
    const hay=[l.guestName,l.guestId,l.receiptId,l.salesOrderId,l.orderNumber,l.employeeId,l.reason,l.type].join(" ").toLowerCase();
    return (!query||hay.includes(query.toLowerCase())) && (scope==="all"||!channel||channel===scope) && (branch==="all"||(l.branchName||l.branchId)===branch);
  }).sort((a,b)=>stampMillis(b.createdAt)-stampMillis(a.createdAt)),[ledger,query,scope,branch]);
  const activePoints = guests.reduce((n,g)=>n+Math.max(0,Number(g.loyaltyPoints)||0),0);
  const issued = ledger.filter(l=>Number(l.change)>0).reduce((n,l)=>n+Number(l.change||0),0);
  const redeemed = ledger.filter(l=>Number(l.change)<0).reduce((n,l)=>n+Math.abs(Number(l.change||0)),0);
  const redemptionRate = issued ? Math.round(redeemed/issued*100) : 0;
  const liability = activePoints * Math.max(0,Number(settings.pesoPerPoint)||0);
  const linked = scopedSales.filter(s=>s.status==="completed"&&s.guestId);
  const anonymous = scopedSales.filter(s=>s.status==="completed"&&!s.guestId);
  const linkedAvg = linked.length ? linked.reduce((n,s)=>n+Number(s.total||0),0)/linked.length : 0;
  const anonymousAvg = anonymous.length ? anonymous.reduce((n,s)=>n+Number(s.total||0),0)/anonymous.length : 0;
  const repeatMembers = guests.filter(g=>Number(g.visitCount||g.totalVisits||0)>1).length;

  async function saveProgram(e) {
    e?.preventDefault?.(); setBusy(true); setError(""); setNotice("");
    try {
      await setDoc(doc(db,...ROOT,"loyalty","settings"),{...settings,spendPerPoint:Number(settings.spendPerPoint),pointsExpiryMonths:Number(settings.pointsExpiryMonths),pesoPerPoint:Number(settings.pesoPerPoint),minimumRedeemPoints:Number(settings.minimumRedeemPoints),maxRedeemPoints:Number(settings.maxRedeemPoints),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""},{merge:true});
      setNotice("Program configuration saved.");
    } catch(e) { setError(e.message||"Could not save program settings."); } finally { setBusy(false); }
  }
  async function saveReward(e) {
    e.preventDefault(); if(!form.name.trim()||Number(form.pointsRequired)<=0) return setError("Enter a reward name and positive points requirement.");
    setBusy(true); setError(""); setNotice("");
    try {
      await addDoc(collection(db,...ROOT,"loyalty","settings","rewards"),{...form,pointsRequired:Number(form.pointsRequired),channels:form.channels.split(",").map(x=>x.trim()).filter(Boolean),status:"draft",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""});
      setShowCreate(false); setForm({name:"",kind:"sku",skuId:"",pointsRequired:"",channels:"dine_in,takeout,pickup,delivery",stockGuardrail:"",taxTreatment:"",startAt:"",endAt:"",description:""});
      setNotice("Reward saved as a draft. It is not visible at POS until separately enabled and integrated.");
    } catch(e) { setError(e.message||"Could not save reward."); } finally { setBusy(false); }
  }
  function exportLedger() {
    const rows=[["created_at","member_id","member_name","change","type","reason","receipt_id","sales_order_id","employee_id","channel"],...filteredLedger.map(l=>[dateText(l.createdAt),l.guestId,l.guestName,l.change,l.type,l.reason,l.receiptId,l.salesOrderId||l.orderId,l.employeeId||l.createdBy,l.channel])];
    const blob=new Blob([csv(rows)],{type:"text/csv;charset=utf-8"}); const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="burgr-labb-loyalty-ledger.csv"; a.click(); URL.revokeObjectURL(url);
  }
  async function toggleProgram() {
    const next={...settings,enabled:settings.enabled===false,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""};
    setSettings(next); try { await setDoc(doc(db,...ROOT,"loyalty","settings"),next,{merge:true}); setNotice(next.enabled?"Loyalty program enabled. Existing balances were retained.":"Loyalty program paused. Existing balances were retained."); } catch(e) {setSettings(settings);setError(e.message);}
  }
  const tabs=[["program","Program & Tiers"],["catalog","Rewards Catalog"],["members","Members & Balances"],["ledger","Points Ledger / Activity"],["stamps","Stamp Cards / Punch Rules"]];
  const statusLabel = x => x || "not recorded";

  return <div className="loyalty-cc">
    <div className="lcc-topbar">
      <div className="lcc-title"><div className="lcc-eyebrow">GUEST RETENTION · MEMBER VALUE</div><h1>Loyalty & Rewards</h1></div>
      <div className="lcc-controls">
        <select value={scope} onChange={e=>setScope(e.target.value)} aria-label="Channel scope"><option value="all">All channels</option>{["dine_in","takeout","pickup","delivery","grabfood","foodpanda"].map(x=><option key={x} value={x}>{x.replaceAll("_"," ")}</option>)}</select>
        <select value={branch} onChange={e=>setBranch(e.target.value)} aria-label="Branch scope">{branches.map(x=><option key={x} value={x}>{x==="all"?"All branches":x}</option>)}</select>
        <div className="lcc-search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search member, phone, ID, SKU or reward"/></div>
        <select value={status} onChange={e=>setStatus(e.target.value)} aria-label="Status"><option value="all">All statuses</option>{["active","draft","paused","expired"].map(x=><option key={x}>{x}</option>)}</select>
        <button className="lcc-primary" onClick={()=>setShowCreate(true)}><Plus size={16}/> New Reward / Rule</button>
        <button className="lcc-quiet" onClick={toggleProgram}>{settings.enabled===false?"Turn program on":"Pause program"}</button>
      </div>
    </div>
    <nav className="lcc-tabs">{tabs.map(([id,label])=><button key={id} className={mode===id?"active":""} onClick={()=>{setMode(id);setSelected(null);}}>{label}</button>)}</nav>
    {error&&<div className="lcc-alert error">{error}</div>}{notice&&<div className="lcc-alert">{notice}</div>}
    <div className="lcc-kpis">
      <div><span>Active members</span><strong>{guests.filter(g=>g.status!=="inactive").length.toLocaleString()}</strong><small>{scopedSales.length?Math.round(linked.length/Math.max(1,scopedSales.filter(s=>s.status==="completed").length)*100):0}% of completed orders linked</small></div>
      <div><span>Points issued · all-time</span><strong>{issued.toLocaleString()}</strong><small>From existing loyalty ledger</small></div>
      <div><span>Redemption rate</span><strong>{redemptionRate}%</strong><small>{redeemed.toLocaleString()} points redeemed / adjusted down</small></div>
      <div><span>Outstanding liability</span><strong>{money(liability)}</strong><small>Based on configured peso value per point</small></div>
      <div><span>Repeat member share</span><strong>{guests.length?Math.round(repeatMembers/guests.length*100):0}%</strong><small>Linked avg ticket {money(linkedAvg)} · guest {money(anonymousAvg)}</small></div>
    </div>
    <div className="lcc-workspace">
      <section className="lcc-main">
        {mode==="program"&&<><div className="lcc-section-head"><div><h2>Program structure & tier rules</h2><p>Configure spend-based earning and inspect existing tier definitions.</p></div><span className={"lcc-status "+(settings.enabled===false?"paused":"active")}>{settings.enabled===false?"Paused":"Active"}</span></div>
          <form className="lcc-rule-grid" onSubmit={saveProgram}>
            <label className="lcc-toggle"><input type="checkbox" checked={settings.enabled!==false} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/> Points earning enabled</label>
            <label>Spend per point (₱)<input type="number" min="1" value={settings.spendPerPoint??100} onChange={e=>setSettings({...settings,spendPerPoint:e.target.value})}/></label>
            <label>Point expiry (months)<input type="number" min="1" max="60" value={settings.pointsExpiryMonths??12} onChange={e=>setSettings({...settings,pointsExpiryMonths:e.target.value})}/></label>
            <label>Value per point (₱)<input type="number" min="0" step=".01" value={settings.pesoPerPoint??1} onChange={e=>setSettings({...settings,pesoPerPoint:e.target.value})}/></label>
            <label>Minimum redemption<input type="number" min="0" value={settings.minimumRedeemPoints??50} onChange={e=>setSettings({...settings,minimumRedeemPoints:e.target.value})}/></label>
            <label>Max points per order · 0 = no cap<input type="number" min="0" value={settings.maxRedeemPoints??0} onChange={e=>setSettings({...settings,maxRedeemPoints:e.target.value})}/></label>
            <label className="lcc-wide">Channel earning multipliers<div className="lcc-multipliers">{["dine_in","takeout","pickup","delivery","grabfood","foodpanda"].map(k=><span key={k}>{k.replaceAll("_"," ")}<input type="number" min="0" step=".1" value={settings.channelMultipliers?.[k]??(settings.excludedChannels?.includes(k)?0:1)} onChange={e=>setSettings({...settings,channelMultipliers:{...settings.channelMultipliers,[k]:Number(e.target.value)}})}/></span>)}</div></label>
            <label className="lcc-toggle"><input type="checkbox" checked={settings.stackWithPromotions===true} onChange={e=>setSettings({...settings,stackWithPromotions:e.target.checked})}/> Stack with Promotions & Discounts</label>
            <div className="lcc-wide lcc-note">Existing tiers: {settings.tiers?.length?settings.tiers.map(t=>t.name+" · "+Number(t.annualSpend||0).toLocaleString()+" annual spend · "+(t.multiplier||1)+"×").join("  /  "):"No tier thresholds configured."} Missing tier qualification windows and perks remain unconfigured.</div>
            <button className="lcc-primary" disabled={busy}>Save program rules</button>
          </form>
        </>}
        {mode==="catalog"&&<><div className="lcc-section-head"><div><h2>Reward catalog</h2><p>SKU-linked rewards and modifiers; draft records do not change POS pricing or stock.</p></div></div>
          <div className="lcc-table-wrap"><table><thead><tr><th>Reward</th><th>Type / SKU</th><th>Points</th><th>Channels</th><th>Stock / tax guardrail</th><th>Status</th></tr></thead><tbody>{rewards.filter(r=>status==="all"||r.status===status).map(r=><tr key={r.id} onClick={()=>setSelected(r)}><td><b>{r.name}</b><small>{r.description||"—"}</small></td><td>{r.kind} · {r.skuId||"SKU not linked"}</td><td>{Number(r.pointsRequired||0).toLocaleString()}</td><td>{(r.channels||[]).join(", ")||"—"}</td><td>{r.stockGuardrail||"Not set"} / {r.taxTreatment||"Not set"}</td><td><span className={"lcc-status "+(r.status||"draft")}>{statusLabel(r.status)}</span></td></tr>)}{!rewards.length&&<tr><td colSpan="6" className="lcc-empty">No reward catalog records found.</td></tr>}</tbody></table></div>
        </>}
        {mode==="members"&&<><div className="lcc-section-head"><div><h2>Member balances</h2><p>Balances are read from existing guest profiles and are not rewritten here.</p></div><span>{memberRows.length} profiles</span></div>
          <div className="lcc-table-wrap"><table><thead><tr><th>Member</th><th>Tier</th><th>Current points</th><th>Lifetime earned</th><th>Lifetime redeemed</th><th>Expiring soon</th><th>Last activity</th></tr></thead><tbody>{memberRows.map(g=>{const rows=ledger.filter(l=>l.guestId===g.id);return <tr key={g.id} onClick={()=>setSelected(g)}><td><b>{g.name||"Unnamed member"}</b><small>{g.phone||"No phone"} · {g.memberId||g.id}</small></td><td>{resolveGuestMembershipTier(g)}</td><td><strong>{Number(g.loyaltyPoints||0).toLocaleString()}</strong></td><td>{rows.filter(l=>Number(l.change)>0).reduce((n,l)=>n+Number(l.change),0).toLocaleString()}</td><td>{rows.filter(l=>Number(l.change)<0).reduce((n,l)=>n+Math.abs(Number(l.change)),0).toLocaleString()}</td><td>—</td><td>{dateText(rows.sort((a,b)=>stampMillis(b.createdAt)-stampMillis(a.createdAt))[0]?.createdAt)}</td></tr>;})}{!memberRows.length&&<tr><td colSpan="7" className="lcc-empty">No member profiles match this search.</td></tr>}</tbody></table></div>
        </>}
        {mode==="ledger"&&<><div className="lcc-section-head"><div><h2>Points ledger & activity</h2><p>Existing immutable activity records, ordered newest first.</p></div><button className="lcc-quiet" onClick={exportLedger}><Download size={15}/> Export CSV</button></div>
          <div className="lcc-table-wrap"><table><thead><tr><th>Timestamp</th><th>Member</th><th>Event</th><th>Points</th><th>Receipt / Order</th><th>Employee</th></tr></thead><tbody>{filteredLedger.map(l=><tr key={l.id} onClick={()=>setSelected(l)}><td>{dateText(l.createdAt)}</td><td><b>{l.guestName||l.guestId||"—"}</b><small>{l.guestId||""}</small></td><td>{l.type||"activity"}<small>{l.reason||"—"}</small></td><td className={Number(l.change)>=0?"positive":"negative"}>{Number(l.change)>0?"+":""}{Number(l.change||0).toLocaleString()}</td><td>{l.receiptId||l.orderNumber||l.salesOrderId||l.orderId||"—"}</td><td>{l.employeeId||l.createdBy||"—"}</td></tr>)}{!filteredLedger.length&&<tr><td colSpan="6" className="lcc-empty">No ledger activity found for this scope.</td></tr>}</tbody></table></div>
        </>}
        {mode==="stamps"&&<><div className="lcc-section-head"><div><h2>Stamp cards & punch rules</h2><p>Existing campaign definitions; no automatic stamp posting is claimed by this screen.</p></div></div>
          <div className="lcc-table-wrap"><table><thead><tr><th>Campaign</th><th>Target stamps</th><th>Qualifying products / categories</th><th>Minimum spend</th><th>Reward validity</th><th>Status</th></tr></thead><tbody>{stamps.filter(s=>status==="all"||s.status===status).map(s=><tr key={s.id} onClick={()=>setSelected(s)}><td><b>{s.name}</b></td><td>{s.target||"—"}</td><td>{[...(s.productIds||[]),...(s.categories||[])].join(", ")||"All eligible catalog items"}</td><td>{money(s.minimumSpend)}</td><td>{s.voucherDays||"—"} days</td><td>{statusLabel(s.status)}</td></tr>)}{!stamps.length&&<tr><td colSpan="6" className="lcc-empty">No stamp campaigns configured.</td></tr>}</tbody></table></div>
        </>}
      </section>
      <aside className="lcc-inspector"><div className="lcc-inspector-head"><div><span>DETAIL INSPECTOR</span><h2>{selected?.name||selected?.guestName||selected?.type||"Program overview"}</h2></div>{selected&&<button onClick={()=>setSelected(null)} aria-label="Clear selection"><X size={16}/></button>}</div>
        {selected ? <><dl>{Object.entries(selected).filter(([k,v])=>!["id","createdAt","updatedAt"].includes(k)&&["string","number","boolean"].includes(typeof v)).slice(0,18).map(([k,v])=><div key={k}><dt>{k.replace(/[A-Z]/g,m=>" "+m).replaceAll("_"," ")}</dt><dd>{String(v)}</dd></div>)}</dl><p className="lcc-note">Inspector is read-only. Member tier override, manual points changes and reward activation require verified manager/admin authorization and are not enabled without the server-side PIN/RBAC flow.</p></> : <div className="lcc-overview"><div><Award/><b>{activePoints.toLocaleString()} pts</b><span>Outstanding member balance</span></div><div><Gift/><b>{vouchers.filter(v=>v.status==="issued").length}</b><span>Issued vouchers</span></div><div><Users/><b>{guests.length}</b><span>Guest profiles</span></div><div><Activity/><b>{ledger.length}</b><span>Ledger events</span></div><p>Refund / void point reversals are not performed here. They must be posted with the linked sales reversal transaction and immutable audit event.</p></div>}
      </aside>
    </div>
    <footer className="lcc-dock"><div><span>LIABILITY SNAPSHOT</span><b>{money(liability)}</b><small>Estimated at {money(settings.pesoPerPoint)} per point · Accounting review</small></div><div><span>EXPIRING POINTS</span><b>Not calculated</b><small>Existing point lots are not consistently available for expiry preview.</small></div><div><span>SYNC STATUS</span><b><RefreshCw size={14}/> Live Firestore listeners</b><small>POS / CRM source records · last refresh on snapshot update</small></div><button className="lcc-quiet" onClick={exportLedger}><Download size={15}/> Export ledger</button></footer>
    {showCreate&&<div className="lcc-modal-backdrop" onClick={()=>setShowCreate(false)}><form className="lcc-modal" onSubmit={saveReward} onClick={e=>e.stopPropagation()}><header><div><span>NEW REWARD</span><h2>Create reward draft</h2></div><button type="button" onClick={()=>setShowCreate(false)}><X size={18}/></button></header><label>Reward name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>Reward type<select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option value="sku">Full SKU</option><option value="modifier">Modifier / upgrade</option><option value="combo_swap">Combo swap</option><option value="peso_credit">Fixed peso credit</option></select></label><label>Linked SKU / modifier group ID<input value={form.skuId} onChange={e=>setForm({...form,skuId:e.target.value})}/></label><label>Points required<input type="number" min="1" required value={form.pointsRequired} onChange={e=>setForm({...form,pointsRequired:e.target.value})}/></label><label>Eligible channels<input value={form.channels} onChange={e=>setForm({...form,channels:e.target.value})}/></label><label>Stock / 86 guardrail<input value={form.stockGuardrail} onChange={e=>setForm({...form,stockGuardrail:e.target.value})}/></label><label>Tax / discount treatment<input value={form.taxTreatment} onChange={e=>setForm({...form,taxTreatment:e.target.value})}/></label><label>Description<textarea value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label><p className="lcc-note">This creates a draft catalog definition only. It does not create vouchers, alter stock, change tax, or expose the reward in POS.</p><div className="lcc-modal-actions"><button type="button" className="lcc-quiet" onClick={()=>setShowCreate(false)}>Cancel</button><button className="lcc-primary" disabled={busy}>Save draft</button></div></form></div>}
  </div>;
}
