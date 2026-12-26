import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp, writeBatch, updateDoc } from "firebase/firestore";
import { Bell, Clock3, Users, ChefHat, CheckCircle2, RefreshCw, AlertTriangle } from "lucide-react";
import "./order-queue.css";

const STORE = "burgr-labb";
const root = ["stores", STORE];
const stampMs = value => value?.toMillis?.() || (value instanceof Date ? value.getTime() : 0);
const elapsed = value => {
  const ms = stampMs(value);
  if (!ms) return "—";
  const mins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return mins < 1 ? "Just now" : mins < 60 ? `${mins}m waiting` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
};
const fmt = value => value?.toDate ? value.toDate().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "—";

export default function OrderQueueRequests() {
  const [orders, setOrders] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [tables, setTables] = useState([]);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [waitError, setWaitError] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const stops = [
      onSnapshot(collection(db, ...root, "sales"), snap => {
        setOrders(snap.docs.map(d => ({id:d.id,...d.data()})).sort((a,b)=>stampMs(a.createdAt)-stampMs(b.createdAt)));
        setError("");
      }, e => setError("Sales queue: " + e.message)),
      onSnapshot(collection(db, ...root, "guests", "waitlist", "records"), snap => {
        setWaitlist(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>stampMs(a.joinedAt)-stampMs(b.joinedAt)));
        setWaitError("");
      }, e => setWaitError("Waitlist is unavailable for this account: " + e.message)),
      onSnapshot(collection(db, ...root, "guests", "tables", "records"), snap => setTables(snap.docs.map(d=>({id:d.id,...d.data()}))), e => setWaitError("Floor-plan tables: " + e.message))
    ];
    return () => stops.forEach(stop=>stop());
  }, []);

  const active = useMemo(()=>orders.filter(o=>!["completed","cancelled"].includes(o.status)),[orders]);
  const newOrders = active.filter(o=>["new","pending_acceptance"].includes(o.status));
  const preparing = active.filter(o=>["preparing","cooking"].includes(o.status));
  const ready = active.filter(o=>["ready","packed"].includes(o.status));
  const waiting = waitlist.filter(w=>w.status==="waiting");
  const readyStale = o => stampMs(o.readyAt || o.updatedAt || o.createdAt)>0 && now-stampMs(o.readyAt || o.updatedAt || o.createdAt)>=6*60000;
  function estimateWait(entry) {
    const zone=entry.zone||"Main Dining", party=Number(entry.partySize||2), joined=stampMs(entry.joinedAt);
    const ahead=waiting.filter(w=>(w.zone||"Main Dining")===zone && (stampMs(w.joinedAt)<joined || (stampMs(w.joinedAt)===joined && w.id<entry.id))).length;
    const compatible=tables.filter(t=>(t.zoneId||"Main Dining")===zone && Number(t.seats||2)>=party);
    const free=compatible.filter(t=>(t.status||"available")==="available").length;
    const occupied=compatible.filter(t=>["occupied","food_in_progress","served","awaiting_payment","reserved","dirty"].includes(t.status)).length;
    if(free>ahead) return 0;
    return Math.max(10,Math.ceil((ahead+1+Math.max(0,occupied-free))/Math.max(1,compatible.length))*25);
  }

  async function advance(order, next) {
    setBusyId(order.id); setError("");
    try {
      const salesRef=doc(db,...root,"sales",order.id);
      const kitchenRef=doc(db,...root,"kitchen",order.id);
      const batch=writeBatch(db);
      const payload={status:next,updatedAt:serverTimestamp()};
      batch.update(salesRef,payload);
      batch.update(kitchenRef,payload);
      await batch.commit();
    } catch(e) { setError("Could not update " + (order.orderNumber||"order") + ": " + e.message); }
    finally { setBusyId(""); }
  }

  async function notifyParty(entry) {
    try {
      await updateDoc(doc(db,...root,"guests","waitlist","records",entry.id), {
        notifiedAt:serverTimestamp(), notifiedBy:auth.currentUser?.uid||"", updatedAt:serverTimestamp()
      });
    } catch(e) { setWaitError("Could not record guest notification: " + e.message); }
  }

  async function seatParty(entry) {
    const options=tables.filter(t=>(t.status||"available")==="available" && Number(t.seats||2)>=Number(entry.partySize||1) && (!entry.zone || !t.zoneId || t.zoneId===entry.zone));
    if (!options.length) { setWaitError("No available table matches this party size and area preference."); return; }
    const table=options[0];
    setBusyId(entry.id); setWaitError("");
    try {
      const tableRef=doc(db,...root,"guests","tables","records",table.id);
      const waitRef=doc(db,...root,"guests","waitlist","records",entry.id);
      await runTransaction(db,async tx=>{
        const [ts,ws]=await Promise.all([tx.get(tableRef),tx.get(waitRef)]);
        if(!ts.exists() || (ts.data().status||"available")!=="available") throw new Error("That table is no longer available.");
        if(!ws.exists() || ws.data().status!=="waiting") throw new Error("This party is no longer waiting.");
        tx.update(tableRef,{status:"occupied",currentGuestName:entry.guestName||"",currentGuestCount:Number(entry.partySize||1),seatedAt:serverTimestamp(),updatedAt:serverTimestamp()});
        tx.update(waitRef,{status:"seated",table:table.name,seatedAt:serverTimestamp(),updatedAt:serverTimestamp()});
      });
    } catch(e) { setWaitError("Could not seat party: "+e.message); }
    finally { setBusyId(""); }
  }

  const card = (order, action, label) => <article className="oq-card" key={order.id}>
    <div className="oq-card-head"><strong>{order.orderNumber||order.id.slice(-7)}</strong><span className={"oq-pill "+(order.status||"new")}>{order.status||"new"}</span></div>
    <div className="oq-meta">{order.serviceType||"POS"} · {order.customerName||"Walk-in"}{order.tableNumber? " · Table "+order.tableNumber:""}</div>
    <ul>{(order.items||[]).map((item,i)=><li key={i}><b>{item.quantity}×</b> {item.name}</li>)}</ul>
    <div className="oq-card-foot"><span><Clock3 size={13}/> {elapsed(order.createdAt)} · {fmt(order.createdAt)}</span><b>₱{Number(order.total||0).toFixed(2)}</b></div>
    {readyStale(order)&&<div className="oq-stale"><AlertTriangle size={14}/> Ready over 6 minutes — check guest / rider</div>}
    {action&&<button disabled={busyId===order.id} onClick={()=>advance(order,action)}>{busyId===order.id?"Saving…":label}</button>}
  </article>;

  return <section className="oq-page">
    <header className="oq-header"><div><div className="oq-eyebrow">LIVE OPERATIONS</div><h1>Order Queue & Requests</h1><p>Live sales, kitchen handoff and walk-in waitlist in one view.</p></div><div className="oq-live"><span/> LIVE · refreshed automatically</div></header>
    {(error||waitError)&&<div className="oq-error">{error||waitError}</div>}
    <div className="oq-metrics">
      <div><small>Active orders</small><strong>{active.length}</strong></div>
      <div><small>New / unstarted</small><strong>{newOrders.length}</strong></div>
      <div><small>In preparation</small><strong>{preparing.length}</strong></div>
      <div><small>Ready / pickup</small><strong>{ready.length}</strong></div>
      <div><small>Walk-in waitlist</small><strong>{waiting.length}</strong></div>
    </div>
    <div className="oq-columns">
      <section className="oq-lane"><h2><Bell size={17}/> New Requests <b>{newOrders.length}</b></h2>{newOrders.length?newOrders.map(o=>card(o,"preparing","Accept & Start")):<p className="oq-empty">No new POS orders.</p>}</section>
      <section className="oq-lane"><h2><ChefHat size={17}/> Cooking <b>{preparing.length}</b></h2>{preparing.length?preparing.map(o=>card(o,"ready","Mark packed / ready")):<p className="oq-empty">No orders in preparation.</p>}</section>
      <section className="oq-lane"><h2><CheckCircle2 size={17}/> Ready for Pickup <b>{ready.length}</b></h2>{ready.length?ready.map(o=>card(o,null,null)):<p className="oq-empty">No orders awaiting pickup.</p>}</section>
    </div>
    <section className="oq-waitlist">
      <div className="oq-section-head"><div><h2><Users size={18}/> Walk-in Waitlist</h2><p>Parties from Reservations & Waitlist · table availability is checked again before seating.</p></div><span>{waiting.length} waiting</span></div>
      {waitError&&!waiting.length?<p className="oq-empty">Waitlist data requires Guest Experience access.</p>:!waiting.length?<p className="oq-empty">No parties waiting.</p>:waiting.map(entry=>{
        const mins=stampMs(entry.joinedAt)?Math.max(0,Math.floor((now-stampMs(entry.joinedAt))/60000)):0;
        const quote=Number(entry.quotedWaitMinutes??entry.estimatedWaitMinutes??estimateWait(entry));
        const overdue=quote>0&&mins>quote;
        return <article className="oq-wait-card" key={entry.id}>
          <div><strong>{entry.guestName||"Walk-in party"}</strong><small>{entry.partySize||1} guests · {entry.zone||"Main Dining"} · {elapsed(entry.joinedAt)}</small></div>
          <div className={"oq-wait-time "+(overdue?"overdue":quote&&mins>=quote*.75?"warning":"")}>{quote===0?"Table available now":quote+" min estimated"}{overdue?" · overdue":""}</div>
          <div className="oq-wait-actions"><button disabled={busyId===entry.id} onClick={()=>notifyParty(entry)}><Bell size={14}/> {entry.notifiedAt?"Mark notified again":"Mark notified"}</button><button disabled={busyId===entry.id} onClick={()=>seatParty(entry)}>Seat at available table</button></div>
        </article>;
      })}
    </section>
    <p className="oq-note">Integration status: this screen reflects existing POS orders and the saved walk-in waitlist. External marketplace inboxes, SMS/Messenger delivery, QR guest requests, payment-proof gating, customer-facing TV/buzzer output, and manager-PIN overrides are not connected yet; no provider actions are simulated here.</p>
  </section>;
}
