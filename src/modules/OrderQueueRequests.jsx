import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from "firebase/firestore";
import {
  Activity, AlertTriangle, Bell, Check, CheckCircle2, ChefHat, Clock3, Eye,
  Filter, History, MessageSquare, PackageCheck, Search, ShieldAlert, Volume2,
  VolumeX, X, Users, Utensils, Truck, Store, RotateCcw
} from "lucide-react";
import "./order-queue.css";

const STORE = STORE_ID;
const root = STORE_ROOT;
const ms = value => value?.toMillis?.() || (value instanceof Date ? value.getTime() : 0);
const time = value => value?.toDate ? value.toDate().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "—";
const money = value => "₱" + Number(value || 0).toFixed(2);
const mins = (a,b=Date.now()) => ms(a) ? Math.max(0,Math.floor((b-ms(a))/60000)) : 0;
const age = (value,now) => {
  const n=mins(value,now);
  return n<1 ? "Just now" : n<60 ? n+"m" : Math.floor(n/60)+"h "+(n%60)+"m";
};
const channelOf = order => String(order.channel || order.serviceType || order.orderType || "Direct").toLowerCase();
const channelGroup = order => {
  const c=channelOf(order);
  if(/grab|foodpanda|web|qr|online|aggregator/.test(c)) return "online";
  if(/messenger|sms|phone|message/.test(c)) return "messaging";
  if(/pickup|takeout|takeaway|counter/.test(c)) return "pickup";
  if(/dine|table|in.?house/.test(c)) return "dine";
  return "all";
};
const labelChannel = order => order.channel || order.serviceType || "Direct / POS";
const itemsSummary = order => (order.items||[]).map(x => (Number(x.quantity)||1)+"× "+(x.name||"Item")).join(", ");
const ts = value => value?.toDate ? value.toDate().toLocaleString() : "Not recorded";

export default function OrderQueueRequests() {
  const [orders,setOrders]=useState([]);
  const [kitchenDocs,setKitchenDocs]=useState({});
  const [waitlist,setWaitlist]=useState([]);
  const [tables,setTables]=useState([]);
  const [inventory,setInventory]=useState([]);
  const [now,setNow]=useState(Date.now());
  const [error,setError]=useState("");
  const [waitError,setWaitError]=useState("");
  const [busyId,setBusyId]=useState("");
  const [selected,setSelected]=useState(null);
  const [channel,setChannel]=useState("all");
  const [search,setSearch]=useState("");
  const [sort,setSort]=useState("sla");
  const [buffer,setBuffer]=useState("0");
  const [muted,setMuted]=useState(false);
  const [showRecall,setShowRecall]=useState(false);
  const [show86,setShow86]=useState(false);
  const [rejecting,setRejecting]=useState(null);
  const [rejectReason,setRejectReason]=useState("Kitchen overloaded");
  const [note,setNote]=useState("");
  const [message,setMessage]=useState("");

  useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(id);},[]);
  useEffect(()=>{
    const stops=[
      onSnapshot(collection(db,...root,"sales"),snap=>{setOrders(snap.docs.map(d=>({id:d.id,...d.data()})));setError("");},e=>setError("Sales feed: "+e.message)),
      onSnapshot(collection(db,...root,"kitchen"),snap=>setKitchenDocs(Object.fromEntries(snap.docs.map(d=>[d.id,d.data()]))),e=>setError("Kitchen feed: "+e.message)),
      onSnapshot(collection(db,...root,"guests","waitlist","records"),snap=>{setWaitlist(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>ms(a.joinedAt)-ms(b.joinedAt)));setWaitError("");},e=>setWaitError("Waitlist access unavailable: "+e.message)),
      onSnapshot(collection(db,...root,"guests","tables","records"),snap=>setTables(snap.docs.map(d=>({id:d.id,...d.data()}))),e=>setWaitError("Floor plan access unavailable: "+e.message)),
      onSnapshot(collection(db,...root,"inventory"),snap=>setInventory(snap.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Inventory availability: "+e.message))
    ];
    return()=>stops.forEach(stop=>stop());
  },[]);

  const liveOrders=useMemo(()=>orders.map(o=>({...o,kitchen:kitchenDocs[o.id]||o.kitchen})),[orders,kitchenDocs]);
  const active=useMemo(()=>liveOrders.filter(o=>!["completed","cancelled","rejected","voided"].includes(String(o.status||"").toLowerCase())),[liveOrders]);
  const incoming=active.filter(o=>["new","pending_acceptance","pending"].includes(String(o.status||"").toLowerCase()));
  const preparing=active.filter(o=>["preparing","cooking","in_progress"].includes(String(o.status||"").toLowerCase()));
  const ready=active.filter(o=>["ready","packed"].includes(String(o.status||"").toLowerCase()));
  const waiting=waitlist.filter(w=>w.status==="waiting");
  const cleared=useMemo(()=>liveOrders.filter(o=>["completed","cancelled","rejected","voided"].includes(String(o.status||"").toLowerCase())).sort((a,b)=>ms(b.completedAt||b.updatedAt||b.createdAt)-ms(a.completedAt||a.updatedAt||a.createdAt)).slice(0,10),[liveOrders]);
  const kdsTimes=liveOrders.filter(o=>ms(o.createdAt)&&ms(o.readyAt)).map(o=>Math.max(0,(ms(o.readyAt)-ms(o.createdAt))/60000));
  const avgPrep=kdsTimes.length?Math.round(kdsTimes.reduce((a,b)=>a+b,0)/kdsTimes.length):null;
  const query=search.trim().toLowerCase();
  const filtered=items=>items.filter(o=>(channel==="all"||channelGroup(o)===channel)&&(!query||[o.orderNumber,o.queueNumber,o.buzzerNumber,o.customerName,o.phone,o.externalReference,o.externalRef,o.riderName,o.tableNumber].some(v=>String(v||"").toLowerCase().includes(query)))).sort((a,b)=>sort==="arrival"?ms(a.createdAt)-ms(b.createdAt):sort==="channel"?labelChannel(a).localeCompare(labelChannel(b)):mins(b.createdAt,now)-mins(a.createdAt));
  const lanes=[{id:"incoming",title:"Incoming requests",icon:Bell,items:filtered(incoming)},{id:"preparing",title:"Preparing",icon:ChefHat,items:filtered(preparing)},{id:"ready",title:"Ready for handoff",icon:PackageCheck,items:filtered(ready)}];
  const readyStale=o=>ms(o.readyAt||o.updatedAt||o.createdAt)>0&&now-ms(o.readyAt||o.updatedAt||o.createdAt)>=6*60000;
  const eta=o=>Math.max(0,Number(o.quotedReadyMinutes||o.quotedPrepMinutes||0)+Number(buffer));
  const availableMenu=inventory.filter(p=>p.isMenuItem===true&&p.active!==false&&p.name);
  const outItems=availableMenu.filter(p=>p.outOfStock===true);

  async function setOrderStatus(order,next,extra={}) {
    setBusyId(order.id);setMessage("");setError("");
    try {
      const salesRef=doc(db,...root,"sales",order.id), kitchenRef=doc(db,...root,"kitchen",order.id);
      await runTransaction(db,async tx=>{
        const [s,k]=await Promise.all([tx.get(salesRef),tx.get(kitchenRef)]);
        if(!s.exists())throw new Error("Order no longer exists.");
        const actorUid=auth.currentUser?.uid||"",now=serverTimestamp();
        const payload={transactionId:order.id,status:next,updatedAt:now,updatedBy:actorUid,actorUid,...extra};
        tx.update(salesRef,payload);
        if(k.exists())tx.update(kitchenRef,payload);
        else tx.set(kitchenRef,{transactionId:order.id,orderNumber:s.data().orderNumber||s.data().queueNumber||order.orderNumber||order.id.slice(-7),items:s.data().items||order.items||[],serviceType:s.data().serviceType||order.serviceType||"",channel:s.data().channel||order.channel||"",customerName:s.data().customerName||order.customerName||"",tableNumber:s.data().tableNumber||order.tableNumber||"",total:Number(s.data().total??order.total??0),createdAt:s.data().createdAt||order.createdAt||now,createdBy:s.data().createdBy||actorUid,updatedAt:now,updatedBy:actorUid,actorUid,sourceModule:s.data().sourceModule||"order-queue",schemaVersion:s.data().schemaVersion||1,...payload});
      });
      setSelected(current=>current?.id===order.id?{...order,status:next,...extra}:current);
      setRejecting(null);
    } catch(e){setError("Could not update order: "+e.message);}
    finally{setBusyId("");}
  }
  async function accept(order){await setOrderStatus(order,"preparing",{acceptedAt:serverTimestamp(),acceptedBy:auth.currentUser?.uid||""});}
  async function reject(order){
    await setOrderStatus(order,"rejected",{rejectedAt:serverTimestamp(),rejectedBy:auth.currentUser?.uid||"",rejectionReason:rejectReason});
  }
  async function notifyParty(entry){
    try{const actorUid=auth.currentUser?.uid||"",now=serverTimestamp();await updateDoc(doc(db,...root,"guests","waitlist","records",entry.id),{notifiedAt:now,notifiedBy:actorUid,updatedAt:now,updatedBy:actorUid,actorUid});}
    catch(e){setWaitError("Could not record notification: "+e.message);}
  }
  async function seatParty(entry){
    const options=tables.filter(t=>(t.status||"available")==="available"&&Number(t.seats||2)>=Number(entry.partySize||1)&&(!entry.zone||!t.zoneId||t.zoneId===entry.zone));
    if(!options.length){setWaitError("No available table matches this party size and area.");return;}
    const table=options[0];setBusyId(entry.id);setWaitError("");
    try{
      const tableRef=doc(db,...root,"guests","tables","records",table.id),waitRef=doc(db,...root,"guests","waitlist","records",entry.id);
      await runTransaction(db,async tx=>{
        const [t,w]=await Promise.all([tx.get(tableRef),tx.get(waitRef)]);
        const actorUid=auth.currentUser?.uid||"",now=serverTimestamp();
        if(!t.exists()||(t.data().status||"available")!=="available")throw new Error("That table is no longer available.");
        if(!w.exists()||w.data().status!=="waiting")throw new Error("This party is no longer waiting.");
        tx.update(tableRef,{status:"occupied",currentGuestName:entry.guestName||"",currentGuestCount:Number(entry.partySize||1),seatedAt:now,updatedAt:now,updatedBy:actorUid,actorUid});
        tx.update(waitRef,{status:"seated",table:table.name,seatedAt:now,updatedAt:now,updatedBy:actorUid,actorUid});
      });
    }catch(e){setWaitError("Could not seat party: "+e.message);}finally{setBusyId("");}
  }
  async function toggle86(item){
    setBusyId(item.id);
    try{const actorUid=auth.currentUser?.uid||"",now=serverTimestamp();await updateDoc(doc(db,...root,"inventory",item.id),{outOfStock:item.outOfStock!==true,stockStatusUpdatedAt:now,stockStatusUpdatedBy:actorUid,updatedAt:now,updatedBy:actorUid,actorUid});}
    catch(e){setError("Could not update 86 status: "+e.message);}finally{setBusyId("");}
  }
  function addInternalNote(){
    if(!selected||!note.trim())return;
    setMessage("Internal notes are not connected to a persistent order-note field yet. No note was saved.");
  }
  function card(order,lane){
    const stale=lane==="ready"&&readyStale(order);
    const title=order.queueNumber||order.buzzerNumber||order.orderNumber||order.id.slice(-7);
    const lines=(order.items||[]).reduce((n,x)=>n+(Number(x.quantity)||1),0);
    const stationItems=order.kitchen?.items||order.kitchen?.ticketItems||[];
    const stationNames=[...new Set(stationItems.map(x=>x.station||x.kdsStation||x.prepStation).filter(Boolean))];
    const proof=order.paymentReference||order.paymentProofUrl||order.paymentProof||order.gcashReference;
    return <article className={"oq-ticket "+(stale?"is-stale":"")} key={order.id} onClick={()=>setSelected(order)}>
      <div className="oq-ticket-top"><strong>{title}</strong><span className={"oq-state "+String(order.status||"new")}>{String(order.status||"new").replaceAll("_"," ")}</span></div>
      <div className="oq-ticket-meta"><span>{labelChannel(order)}</span><span>{order.tableNumber?"Table "+order.tableNumber:order.customerName||"Walk-in"}</span></div>
      <div className="oq-ticket-items"><strong>{lines} items</strong><span>{itemsSummary(order)||"Item details unavailable"}</span></div>{lane==="incoming"&&<div className="oq-payment-flag">{proof?"Payment reference attached":"Payment verification not recorded"}</div>}{lane==="preparing"&&<div className="oq-station-progress">{stationNames.length?stationNames.map(name=><span key={name}>{name}</span>):<span>Station progress not recorded</span>}</div>}
      <div className="oq-ticket-bottom"><span><Clock3 size={13}/>{age(order.createdAt,now)} · {time(order.createdAt)}</span><b>{money(order.total)}</b></div>{(order.quotedReadyMinutes||order.quotedPrepMinutes)&&<div className="oq-eta">Quoted handoff ETA: {eta(order)} min including buffer</div>}
      {stale&&<div className="oq-stale"><AlertTriangle size={13}/> Ready for {age(order.readyAt||order.updatedAt,now)} — check handoff</div>}
      <div className="oq-ticket-actions" onClick={e=>e.stopPropagation()}>
        {lane==="incoming"&&<><button className="oq-action-primary" disabled={busyId===order.id} onClick={()=>accept(order)}>Accept & send to KDS</button><button className="oq-action-quiet" disabled={busyId===order.id} onClick={()=>{setRejecting(order);setSelected(order);}}>Reject</button></>}
        {lane==="preparing"&&<><button className="oq-action-primary" disabled={busyId===order.id} onClick={()=>setOrderStatus(order,"ready",{readyAt:serverTimestamp()})}>Mark ready</button><button className="oq-action-quiet" onClick={()=>setSelected(order)}>Inspect</button></>}
        {lane==="ready"&&<><button className="oq-action-primary" disabled={busyId===order.id} onClick={()=>setOrderStatus(order,"completed",{collectedAt:serverTimestamp(),completedAt:serverTimestamp()})}>Collected / dispatched</button><button className="oq-action-quiet" onClick={()=>setSelected(order)}>Inspect</button></>}
      </div>
    </article>;
  }
  function waitEstimate(entry){
    const zone=entry.zone||"Main Dining",party=Number(entry.partySize||2),joined=ms(entry.joinedAt);
    const ahead=waiting.filter(w=>(w.zone||"Main Dining")===zone&&(ms(w.joinedAt)<joined||(ms(w.joinedAt)===joined&&w.id<entry.id))).length;
    const compatible=tables.filter(t=>(t.zoneId||"Main Dining")===zone&&Number(t.seats||2)>=party);
    const free=compatible.filter(t=>(t.status||"available")==="available").length;
    return free>ahead?0:Math.max(10,Math.ceil((ahead+1)/Math.max(1,compatible.length))*25);
  }

  return <section className="oq-command">
    <header className="oq-heading"><div><div className="oq-kicker">SALES & KITCHEN / LIVE OPERATIONS</div><h1>Order Queue & Requests</h1><p>One command center for incoming orders, kitchen progress and guest handoff.</p></div><div className="oq-live"><i/> LIVE FEED</div></header>
    {(error||waitError)&&<div className="oq-alert"><AlertTriangle size={15}/>{error||waitError}</div>}
    <div className="oq-controlbar">
      <div className="oq-channel-pills">{[["all","All"],["online","Online"],["messaging","Messaging"],["pickup","Pickup"],["dine","Dine-In"]].map(([id,label])=><button key={id} className={channel===id?"active":""} onClick={()=>setChannel(id)}>{label}</button>)}</div>
      <label className="oq-search"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Queue #, guest, phone, external ref"/></label>
      <select className="oq-sort" value={sort} onChange={e=>setSort(e.target.value)} aria-label="Sort queue"><option value="sla">SLA urgency</option><option value="arrival">Arrival time</option><option value="channel">Channel</option></select>
      <div className="oq-tools">
        <button onClick={()=>setShowRecall(v=>!v)} title="Recall cleared tickets"><History size={16}/><span>Recall</span></button>
        <button onClick={()=>setShow86(v=>!v)} title="Out of stock controls"><ShieldAlert size={16}/><span>86 ({outItems.length})</span></button>
        <button onClick={()=>setMuted(v=>!v)} title={muted?"Unmute audio alerts":"Mute audio alerts"}>{muted?<VolumeX size={16}/>:<Volume2 size={16}/>}<span>{muted?"Muted":"Audio"}</span></button>
        <span className="oq-shift"><Activity size={15}/> Shift / Z-Day data unavailable</span>
      </div>
    </div>
    <div className="oq-loadbar"><div className="oq-load-stat"><ChefHat size={17}/><span><b>{preparing.length}</b> active KDS tickets</span></div><div className="oq-load-stat"><Clock3 size={17}/><span>Avg prep <b>{avgPrep===null?"—":avgPrep+"m"}</b></span></div><label>Prep buffer<select value={buffer} onChange={e=>setBuffer(e.target.value)}><option value="0">Normal</option><option value="10">+10 min</option><option value="15">+15 min</option></select></label><small>Quoted ETA display adds the selected buffer where an order quote exists.</small></div>
    {showRecall&&<section className="oq-recall"><div className="oq-dock-title"><h2><History size={17}/> Recently cleared</h2><button onClick={()=>setShowRecall(false)}><X size={16}/></button></div>{cleared.length?cleared.map(o=><button className="oq-recall-item" key={o.id} onClick={()=>setSelected(o)}><b>{o.queueNumber||o.buzzerNumber||o.orderNumber||o.id.slice(-7)}</b><span>{o.customerName||labelChannel(o)}</span><small>{o.status} · {time(o.updatedAt||o.completedAt)}</small></button>):<p className="oq-empty">No cleared orders in the available records.</p>}</section>}
    {show86&&<section className="oq-recall"><div className="oq-dock-title"><h2><ShieldAlert size={17}/> Menu 86 controls</h2><button onClick={()=>setShow86(false)}><X size={16}/></button></div>{availableMenu.length?availableMenu.map(p=><div className="oq-86-row" key={p.id}><span><b>{p.name}</b><small>{p.outOfStock?"Currently 86":"Available"}</small></span><button disabled={busyId===p.id} onClick={()=>toggle86(p)}>{p.outOfStock?"Restore":"86 item"}</button></div>):<p className="oq-empty">No active menu items found in inventory.</p>}</section>}
    <div className="oq-lanes">{lanes.map(lane=><section className={"oq-lane oq-lane-"+lane.id} key={lane.id}><header><div><lane.icon size={18}/><h2>{lane.title}</h2></div><b>{lane.items.length}</b></header><div className="oq-lane-body">{lane.items.length?lane.items.map(o=>card(o,lane.id)):<div className="oq-lane-empty"><span>{lane.id==="incoming"?"No incoming requests":lane.id==="preparing"?"Nothing in preparation":"No orders waiting for handoff"}</span><small>New live records will appear here automatically.</small></div>}</div></section>)}</div>
    <section className="oq-dock">
      <div className="oq-dock-section oq-wait-dock"><div className="oq-dock-title"><div><Users size={17}/><h2>Walk-in waitlist</h2><b>{waiting.length} waiting</b></div></div>
        {waiting.length?waiting.map(w=>{const elapsed=mins(w.joinedAt,now),quote=Number(w.quotedWaitMinutes??w.estimatedWaitMinutes??waitEstimate(w)),over=quote>0&&elapsed>quote;return <article className="oq-wait-row" key={w.id}><div><strong>{w.guestName||"Walk-in party"}</strong><small>{w.partySize||1} guests · {w.zone||"Main Dining"} · {age(w.joinedAt,now)}</small></div><span className={over?"overdue":""}>{quote===0?"Available now":quote+"m quoted"}</span><div><button disabled={busyId===w.id} onClick={()=>notifyParty(w)}><Bell size={13}/>{w.notifiedAt?"Notify again":"Notify"}</button><button disabled={busyId===w.id} onClick={()=>seatParty(w)}>Seat</button></div></article>; }):<p className="oq-empty">No walk-in parties waiting.</p>}
        {waitError&&<small className="oq-muted">{waitError}</small>}
      </div>
      <div className="oq-dock-section oq-request-dock"><div className="oq-dock-title"><div><MessageSquare size={17}/><h2>Dining & QR requests</h2></div></div><div className="oq-unavailable"><span>No live request feed connected</span><small>Call-server, bill-out and add-on requests will appear here when a table/QR request source is configured. Nothing is simulated.</small></div></div>
    </section>
    <p className="oq-footnote">Live sources: existing sales, kitchen, inventory, guest waitlist and floor-plan records. Marketplace inboxes, SMS/Messenger delivery, payment verification, customer buzzer output, Z-day status and manager PIN/audit workflows are not connected in this build.</p>

    {selected&&<div className="oq-drawer-backdrop" onClick={()=>{setSelected(null);setRejecting(null);}}><aside className="oq-inspector" onClick={e=>e.stopPropagation()}><header><div><small>ORDER INSPECTOR</small><h2>{selected.queueNumber||selected.buzzerNumber||selected.orderNumber||selected.id.slice(-7)}</h2></div><button onClick={()=>setSelected(null)}><X size={19}/></button></header>
      <div className="oq-inspector-tags"><span>{labelChannel(selected)}</span><span>{selected.status||"Status unavailable"}</span></div>
      <div className="oq-inspector-section"><h3>Order & audit metadata</h3>{[["Requested",selected.requestedAt||selected.createdAt],["Accepted",selected.acceptedAt],["Ready",selected.readyAt],["Collected",selected.collectedAt],["Terminal / source",selected.terminalId||selected.sourceId],["Cashier",selected.createdByName||selected.createdBy],["Packer",selected.packedByName||selected.packedBy],["Receipt / invoice",selected.receiptNumber||selected.invoiceNumber]].map(([k,v])=><div className="oq-meta-row" key={k}><span>{k}</span><b>{v&&typeof v==="object"?ts(v):v||"Not recorded"}</b></div>)}</div>
      <div className="oq-inspector-section"><h3>Items</h3>{(selected.items||[]).length?(selected.items||[]).map((item,i)=><div className="oq-inspect-item" key={i}><div><b>{Number(item.quantity)||1}× {item.name||"Item"}</b><small>{item.modifiers?.map(m=>m.name||m.label||m).join(", ")||item.notes||"No modifier notes recorded"}</small></div><strong>{money(item.lineTotal??item.total??(Number(item.price||0)*Number(item.quantity||1)))}</strong></div>):<p className="oq-empty">No item detail stored on this order.</p>}</div>
      <div className="oq-inspector-section"><h3>Guest & handoff</h3><p>{selected.customerName||"Guest not recorded"} · {selected.phone||"No phone recorded"}</p><p>{selected.tableNumber?"Table "+selected.tableNumber:selected.deliveryAddress||selected.riderName||"No handoff detail recorded"}</p><p>Payment: {selected.paymentStatus||selected.paymentMethod||"Not recorded"}</p></div>
      {rejecting?.id===selected.id&&<div className="oq-reject-box"><label>Rejection reason<select value={rejectReason} onChange={e=>setRejectReason(e.target.value)}><option>Sold out</option><option>Kitchen overloaded</option><option>Payment unverified</option></select></label><button className="oq-action-primary" disabled={busyId===selected.id} onClick={()=>reject(selected)}>Confirm rejection</button></div>}
      <div className="oq-inspector-section"><h3>Internal note</h3><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="Write an internal note…"/><button className="oq-action-quiet" onClick={addInternalNote}>Add note</button>{message&&<small className="oq-muted">{message}</small>}</div>
      <small className="oq-muted">Kitchen reprints, payment verification, refunds, waste posting and PIN-gated exceptions are not enabled here.</small>
    </aside></div>}
  </section>;
}
