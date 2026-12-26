import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { normalizeFirestoreError } from "../services/recordValidation.js";
import { RESERVATION_STATUSES, RESERVATION_ACTIVE_STATUSES, RESERVATION_TRANSITIONS } from "../config/transactionLifecycle.js";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp, setDoc, updateDoc
} from "firebase/firestore";
import {
  AlertTriangle, ArrowLeft, ArrowRight, CalendarDays, Check,
  Download, ExternalLink, Filter, LayoutGrid, List, Plus, Search,
  ShieldAlert, Users, Utensils, X
} from "lucide-react";

const STORE = STORE_ID;
const ROOT = STORE_ROOT;
const reservationsRef = () => collection(db, ...ROOT, "guests", "reservations", "records");
const guestsRef = () => collection(db, ...ROOT, "guests");
const tablesRef = () => collection(db, ...ROOT, "guests", "tables", "records");
const loyaltyRef = () => collection(db, ...ROOT, "guests", "loyalty", "records");
const waitlistRef = () => collection(db, ...ROOT, "guests", "waitlist", "records");
const salesRef = () => collection(db, ...ROOT, "sales");
const dateKey = (d = new Date()) => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
const dateTime = (date,time="00:00") => new Date(date+"T"+time);
const money = n => "₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const asDate = value => value?.toDate ? value.toDate() : value instanceof Date ? value : value ? new Date(value) : null;
const when = value => { const d=asDate(value); return d&&!Number.isNaN(d.getTime())?d.toLocaleString("en-PH",{dateStyle:"medium",timeStyle:"short"}):"—"; };
const statusLabel = value => ({booked:"Confirmed",arrived:"Checked in",seated:"Seated",completed:"Completed",no_show:"No-show",cancelled:"Cancelled"}[value||"booked"] || String(value||"Booked").replaceAll("_"," "));
const activeStatus = r => RESERVATION_ACTIVE_STATUSES.includes(r.status||"booked");
const shiftOf = time => { const h=Number(String(time||"").split(":")[0]||0); return h>=11&&h<14?"Lunch":h>=14&&h<17?"Meriyenda / Afternoon":h>=17&&h<23?"Dinner":"Other"; };
const bookingStart = r => dateTime(r.date||dateKey(),r.time||"00:00").getTime();
const bookingEnd = r => bookingStart(r)+Math.max(30,Number(r.duration)||75)*60000;
const guestLabel = g => g?.name || g?.displayName || g?.phone || "Guest";
const sourceLabel = v => ({ "walk-in":"Walk-in","phone":"Phone","facebook":"Messenger / Facebook","website":"Web / Online","partner":"Partner" }[v] || v || "Walk-in");

export default function ReservationsCommandCenter(){
  const [reservations,setReservations]=useState([]);
  const [guests,setGuests]=useState([]);
  const [tables,setTables]=useState([]);
  const [loyalty,setLoyalty]=useState([]);
  const [waitlist,setWaitlist]=useState([]);
  const [sales,setSales]=useState([]);
  const [selectedDate,setSelectedDate]=useState(dateKey());
  const [shift,setShift]=useState("All Shifts");
  const [view,setView]=useState("ledger");
  const [statusFilter,setStatusFilter]=useState("all");
  const [search,setSearch]=useState("");
  const [selectedId,setSelectedId]=useState("");
  const [tableChoice,setTableChoice]=useState("");
  const [showCreate,setShowCreate]=useState(false);
  const [editingId,setEditingId]=useState("");
  const [form,setForm]=useState({guestId:"",guestName:"",phone:"",email:"",date:dateKey(),time:"18:00",duration:"75",partySize:"2",zone:"Main Dining",table:"",source:"phone",tags:"",notes:""});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [lastSync,setLastSync]=useState(null);

  useEffect(()=>{
    const sources=[
      [reservationsRef(),setReservations,"Reservations"],
      [guestsRef(),setGuests,"Guest profiles"],
      [tablesRef(),setTables,"Tables"],
      [loyaltyRef(),setLoyalty,"Loyalty ledger"],
      [waitlistRef(),setWaitlist,"Waitlist"],
      [salesRef(),setSales,"Sales history"]
    ];
    const stops=sources.map(([ref,setter,label])=>onSnapshot(ref,snap=>{
      setter(snap.docs.map(d=>({id:d.id,...d.data()})));
      setLastSync(new Date());
      setError("");
    },e=>setError(label+" sync: "+(e.message||"Access unavailable."))));
    return ()=>stops.forEach(stop=>stop());
  },[]);

  const dayBookings=useMemo(()=>reservations.filter(r=>r.date===selectedDate),[reservations,selectedDate]);
  const filtered=useMemo(()=>{
    const q=search.trim().toLowerCase();
    return dayBookings.filter(r=>{
      const status=r.status||"booked";
      const late=activeStatus(r)&&["booked","arrived"].includes(status)&&bookingStart(r)<Date.now()-10*60000&&r.date===dateKey();
      const depositPending=["pending","unverified","awaiting_verification"].includes(String(r.depositStatus||"").toLowerCase());
      const matchesStatus=statusFilter==="all" ||
        (statusFilter==="confirmed"&&status==="booked") ||
        (statusFilter==="seated"&&["arrived","seated"].includes(status)) ||
        (statusFilter==="late"&&late) ||
        (statusFilter==="deposit_pending"&&depositPending) || status===statusFilter;
      const matchesShift=shift==="All Shifts"||shiftOf(r.time)===shift;
      const matchesQuery=!q||[r.guestName,r.phone,r.email,r.id,r.reservationId,r.bookingId,r.table,r.tableId].some(v=>String(v||"").toLowerCase().includes(q));
      return matchesStatus&&matchesShift&&matchesQuery;
    }).sort((a,b)=>String(a.time||"").localeCompare(String(b.time||"")));
  },[dayBookings,statusFilter,shift,search]);
  const selected=filtered.find(r=>r.id===selectedId)||dayBookings.find(r=>r.id===selectedId)||filtered[0]||null;
  useEffect(()=>{if(selected&&!selectedId)setSelectedId(selected.id);},[selected,selectedId]);
  useEffect(()=>{setTableChoice(selected?.tableId||tables.find(t=>t.name===selected?.table)?.id||"");},[selected?.id,selected?.tableId,selected?.table,tables]);

  const totalCovers=dayBookings.filter(activeStatus).reduce((n,r)=>n+Math.max(0,Number(r.partySize)||0),0);
  const slotLoads=dayBookings.filter(activeStatus).reduce((acc,r)=>{const key=(r.time||"00:00").slice(0,2)+":"+String(Math.floor(Number((r.time||"00:00").slice(3,5))/30)*30).padStart(2,"0");acc[key]=(acc[key]||0)+Number(r.partySize||0);return acc;},{});
  const peak=Object.entries(slotLoads).sort((a,b)=>b[1]-a[1])[0];
  const capacity=tables.reduce((n,t)=>n+Math.max(0,Number(t.seats)||0),0);
  const preorderCount=dayBookings.filter(r=>Array.isArray(r.preOrders)&&r.preOrders.length||Array.isArray(r.preOrderItems)&&r.preOrderItems.length).length;
  const deposits=dayBookings.reduce((a,r)=>a+Number(r.depositAmount||r.deposit||0),0);
  const pendingDeposits=dayBookings.filter(r=>["pending","unverified","awaiting_verification"].includes(String(r.depositStatus||"").toLowerCase())).length;
  const riskCount=dayBookings.filter(r=>["booked","arrived"].includes(r.status||"booked")&&bookingStart(r)<Date.now()-10*60000&&r.date===dateKey()).length+
    guests.filter(g=>Number(g.noShowCount||g.noShows||0)>0).filter(g=>dayBookings.some(r=>r.guestId===g.id)).length;
  const waitingCount=waitlist.filter(w=>["waiting","held"].includes(w.status)).length;

  function moveDate(delta){const d=dateTime(selectedDate,"12:00");d.setDate(d.getDate()+delta);setSelectedDate(dateKey(d));}
  function navigate(section,module){const p=new URLSearchParams(window.location.search);p.set("section",section);p.set("module",module);window.history.pushState({},"",window.location.pathname+"?"+p.toString());window.dispatchEvent(new PopStateEvent("popstate"));}
  function openCreate(){setEditingId("");setError("");setNotice("");setForm({...form,date:selectedDate,guestId:"",guestName:"",phone:"",email:"",time:"18:00",duration:"75",partySize:"2",zone:"Main Dining",table:"",source:"phone",tags:"",notes:""});setShowCreate(true);}
  function openEdit(item){setEditingId(item.id);setError("");setNotice("");setForm({guestId:item.guestId||"",guestName:item.guestName||"",phone:item.phone||"",email:item.email||"",date:item.date||selectedDate,time:item.time||"18:00",duration:String(item.duration||75),partySize:String(item.partySize||2),zone:item.zone||"Main Dining",table:item.tableId||"",source:item.source||"phone",tags:Array.isArray(item.tags)?item.tags.join(", "):"",notes:item.notes||""});setShowCreate(true);}
  async function createReservation(e){
    e.preventDefault();setBusy(true);setError("");setNotice("");
    try{
      if(!form.guestName.trim()||!form.date||!form.time||Number(form.partySize)<1)throw new Error("Enter a guest, valid date/time and party size.");
      const duration=Math.max(30,Number(form.duration)||75),start=dateTime(form.date,form.time).getTime(),end=start+duration*60000;
      if(!Number.isFinite(start))throw new Error("Enter a valid booking date and time.");
      const chosen=tables.find(t=>t.id===form.table||t.name===form.table);
      if(form.table&&!chosen)throw new Error("The selected table no longer exists.");
      if(chosen){
        const conflict=reservations.find(r=>r.id!==editingId&&r.date===form.date&&activeStatus(r)&&(r.tableId===chosen.id||r.table===chosen.name)&&start<bookingEnd(r)&&end>bookingStart(r));
        if(conflict)throw new Error("That table conflicts with "+(conflict.guestName||"another reservation")+".");
        if(Number(chosen.seats||2)<Number(form.partySize))throw new Error("The selected table does not have enough seats.");
      }
      const linked=guests.find(g=>g.id===form.guestId)||guests.find(g=>form.phone.trim()&&String(g.phone||"").replace(/\s/g,"")===form.phone.trim().replace(/\s/g,""));
      const ref=editingId?doc(reservationsRef(),editingId):doc(reservationsRef());
      const bookingId=editingId?(reservations.find(r=>r.id===editingId)?.bookingId||"RSV-"+ref.id.slice(-7).toUpperCase()):"RSV-"+ref.id.slice(-7).toUpperCase();
      const payload={
        reservationId:ref.id,bookingId,guestId:linked?.id||form.guestId||"",
        guestName:form.guestName.trim(),phone:form.phone.trim(),email:form.email.trim(),
        date:form.date,time:form.time,duration,partySize:Math.max(1,Number(form.partySize)||1),
        zone:form.zone,table:chosen?.name||"",tableId:chosen?.id||"",source:form.source,
        tags:form.tags.split(",").map(x=>x.trim()).filter(Boolean),notes:form.notes.trim(),
        updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""
      };
      if(editingId) await updateDoc(ref,payload);
      else await setDoc(ref,{...payload,status:"booked",createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""});
      setSelectedId(ref.id);setShowCreate(false);setEditingId("");setNotice(editingId?"Reservation updated.":"Reservation saved to the existing Firestore reservation ledger.");
    }catch(e){setError(normalizeFirestoreError(e,"Reservation could not be saved."));}finally{setBusy(false);}
  }
  async function changeStatus(item,status){
    if(!item)return;
    const current=item.status||"booked";
    if(!RESERVATION_STATUSES.includes(status)||!RESERVATION_TRANSITIONS[current]?.includes(status)) {
      setError("This reservation status transition is not allowed.");
      return;
    }
    setBusy(true);setError("");setNotice("");
    try{await updateDoc(doc(reservationsRef(),item.id),{status,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||"",...(status==="arrived"?{arrivedAt:serverTimestamp()}:{}),...(status==="completed"?{completedAt:serverTimestamp()}:{})});setNotice("Reservation status updated.");}
    catch(e){setError(normalizeFirestoreError(e,"Reservation status update failed."));}finally{setBusy(false);}
  }
  async function seatNow(item){
    const table=tables.find(t=>t.id===tableChoice);
    if(!table) return setError("Choose an available table before seating this party.");
    setBusy(true);setError("");setNotice("");
    try{
      const rRef=doc(reservationsRef(),item.id),tRef=doc(tablesRef(),table.id);
      await runTransaction(db,async tx=>{
        const [rs,ts]=await Promise.all([tx.get(rRef),tx.get(tRef)]);
        if(!rs.exists()||!activeStatus(rs.data()))throw new Error("This reservation is no longer active.");
        if(!RESERVATION_TRANSITIONS[rs.data().status||"booked"]?.includes("seated"))throw new Error("This reservation cannot be seated from its current status.");
        if(!ts.exists()||!["available","reserved"].includes(ts.data().status||"available"))throw new Error("That table is no longer available.");
        if(Number(ts.data().seats||2)<Number(rs.data().partySize||1))throw new Error("The selected table is too small.");
        tx.update(tRef,{status:"occupied",currentGuestName:rs.data().guestName||"",currentGuestCount:Number(rs.data().partySize||1),seatedAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""});
        tx.update(rRef,{status:"seated",table:ts.data().name||"",tableId:table.id,seatedAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""});
      });
      setNotice("Party seated and table occupancy posted atomically. Start or attach the dining check from POS; no check was fabricated.");
    }catch(e){setError(normalizeFirestoreError(e,"Seating could not be completed."));}finally{setBusy(false);}
  }
  function startPOSOrder(item){
    if(!item||item.status!=="seated"){setError("Seat this reservation before starting its POS order.");return;}
    if(item.salesOrderId){setNotice("This reservation is already linked to POS order "+(item.orderNumber||item.salesOrderId)+".");return;}
    const p=new URLSearchParams(window.location.search);
    p.set("section","sales");p.set("module","Sales & Kitchen");
    p.set("reservationId",item.id);p.set("guestId",item.guestId||"");
    p.set("customerName",item.guestName||"");p.set("table",item.table||"");p.set("tableId",item.tableId||"");
    window.history.pushState({},"",window.location.pathname+"?"+p.toString());
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  function exportManifest(){
    const rows=[["Booking ID","Date","Time","Guest","Phone","Pax","Zone","Table","Source","Status","Deposit","Pre-orders","Notes"],
      ...dayBookings.map(r=>[r.bookingId||r.reservationId||r.id,r.date,r.time,r.guestName,r.phone,r.partySize,r.zone,r.table,sourceLabel(r.source),statusLabel(r.status),r.depositAmount||r.deposit||"",JSON.stringify(r.preOrders||r.preOrderItems||[]),r.notes||""])];
    const csv=rows.map(row=>row.map(v=>'"'+String(v??"").replaceAll('"','""')+'"').join(",")).join("\r\n");
    const url=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download="BURGR-LABB-reservations-"+selectedDate+".csv";a.click();URL.revokeObjectURL(url);
  }

  const linkedGuest=selected&&(guests.find(g=>g.id===selected.guestId)||guests.find(g=>selected.phone&&g.phone===selected.phone)||guests.find(g=>g.name===selected.guestName));
  const visitCount=linkedGuest?sales.filter(s=>s.customerId===linkedGuest.id||s.guestId===linkedGuest.id||String(s.customerName||s.guestName||"").toLowerCase()===String(linkedGuest.name||"").toLowerCase()).length:0;
  const points=linkedGuest?Number(linkedGuest.loyaltyPoints||0):0;
  const loyaltyRows=linkedGuest?loyalty.filter(x=>x.guestId===linkedGuest.id):[];
  const guestReservations=linkedGuest?reservations.filter(r=>r.guestId===linkedGuest.id||r.phone===linkedGuest.phone):[];
  const selectedPreorders=selected?.preOrders||selected?.preOrderItems||[];
  const timelineSlots=Array.from({length:26},(_,i)=>{const mins=9*60+i*30;return String(Math.floor(mins/60)).padStart(2,"0")+":"+String(mins%60).padStart(2,"0");});
  const capacitySlots=Array.from({length:24},(_,i)=>{const mins=10*60+i*30;return String(Math.floor(mins/60)).padStart(2,"0")+":"+String(mins%60).padStart(2,"0");});
  const statusPills=[["all","All"],["confirmed","Booked"],["arrived","Checked-in"],["seated","Seated"],["completed","Completed"],["late","Late / Grace"],["no_show","No-show"],["cancelled","Cancelled"],["deposit_pending","Deposit pending"]];

  return <main className="rc-workspace">
    <header className="rc-topbar">
      <div className="rc-title"><span>GUEST EXPERIENCE / OPERATIONS</span><h1>Reservations Command Center</h1><p>Service pacing, guest context and seating handoff in one workspace.</p></div>
      <div className="rc-date-controls"><button aria-label="Previous day" onClick={()=>moveDate(-1)}><ArrowLeft size={16}/></button><label><CalendarDays size={15}/><input type="date" value={selectedDate} onChange={e=>setSelectedDate(e.target.value)}/></label><button aria-label="Next day" onClick={()=>moveDate(1)}><ArrowRight size={16}/></button><select value={shift} onChange={e=>setShift(e.target.value)}><option>All Shifts</option><option>Lunch</option><option>Meriyenda / Afternoon</option><option>Dinner</option></select></div>
      <div className="rc-utilities"><button className="rc-primary" onClick={openCreate}><Plus size={16}/> New Reservation</button><button onClick={()=>navigate("sales","Order Queue & Requests")}><Users size={15}/> Walk-In Waitlist ({waitingCount})</button><button disabled title="Requires a connected manager PIN / RBAC approval workflow"><ShieldAlert size={15}/> Booking Rules</button></div>
    </header>
    {error&&<div className="rc-alert error"><AlertTriangle size={16}/>{error}</div>}
    {notice&&<div className="rc-alert"><Check size={16}/>{notice}</div>}
    <section className="rc-kpis">
      <article><span>Total booked covers</span><strong>{totalCovers}</strong><small>{dayBookings.filter(activeStatus).length} active parties · {dayBookings.length} total records</small></article>
      <article><span>Peak slot load</span><strong>{peak?peak[1]+" pax":"—"}</strong><small>{peak?peak[0]+" · "+capacity+" seats configured":"No active bookings"}</small></article>
      <article><span>Pre-orders / prep impact</span><strong>{preorderCount}</strong><small>Bookings with saved advance items</small></article>
      <article><span>Deposits recorded</span><strong>{money(deposits)}</strong><small>{pendingDeposits} pending verification</small></article>
      <article><span>No-show & late risk</span><strong>{riskCount}</strong><small>Overdue arrivals and linked guest flags</small></article>
    </section>
    <section className="rc-controls">
      <div className="rc-search"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search guest, phone, booking ID or table number"/><button onClick={()=>setSearch("")} aria-label="Clear search"><X size={14}/></button></div>
      <div className="rc-status-pills">{statusPills.map(([v,l])=><button key={v} className={statusFilter===v?"active":""} onClick={()=>setStatusFilter(v)}>{l}</button>)}</div>
      <div className="rc-view-switch"><button className={view==="timeline"?"active":""} onClick={()=>setView("timeline")}><LayoutGrid size={14}/> Timeline</button><button className={view==="ledger"?"active":""} onClick={()=>setView("ledger")}><List size={14}/> Booking ledger</button><button className={view==="capacity"?"active":""} onClick={()=>setView("capacity")}><Filter size={14}/> Floor hold capacity</button></div>
    </section>
    <section className="rc-split">
      <div className="rc-schedule">
        <div className="rc-panel-head"><div><h2>{view==="timeline"?"Service timeline":view==="capacity"?"Floor hold capacity":"Booking ledger"}</h2><p>{filtered.length} matching reservations · {selectedDate}</p></div><span>{tables.length} tables / {capacity} seats</span></div>
        {view==="ledger"&&<div className="rc-table-wrap"><table className="rc-table"><thead><tr><th>Time</th><th>Guest & contact</th><th>Pax</th><th>Zone / table</th><th>Source</th><th>Deposit / pre-order</th><th>Status</th><th>Host</th></tr></thead><tbody>
          {filtered.map(r=><tr key={r.id} className={selected?.id===r.id?"selected":""} onClick={()=>setSelectedId(r.id)}><td><b>{r.time||"—"}</b><small>{r.duration||75} min</small></td><td><b>{r.guestName||"Guest"}</b><small>{r.phone||r.email||"No contact"}</small></td><td>{r.partySize||1}</td><td><b>{r.zone||"Main Dining"}</b><small>{r.table||"Unassigned"}</small></td><td>{sourceLabel(r.source)}</td><td><b>{Number(r.depositAmount||r.deposit)>0?money(r.depositAmount||r.deposit):"—"}</b><small>{(r.preOrders||r.preOrderItems||[]).length||0} items</small></td><td><span className={"rc-status "+(r.status||"booked")}>{statusLabel(r.status)}</span></td><td>{r.hostName||r.createdBy||"—"}</td></tr>)}
          {!filtered.length&&<tr><td colSpan="8" className="rc-empty">No reservations match this date and filter.</td></tr>}
        </tbody></table></div>}
        {view==="timeline"&&<div className="rc-timeline-scroll"><div className="rc-timeline"><div className="rc-time-head"><b>Zone / table</b>{timelineSlots.map(t=><span key={t}>{t}</span>)}</div>
          {tables.length?tables.map(t=><div className="rc-time-row" key={t.id}><strong>{t.name}<small>{t.zoneId||"Main Dining"} · {t.seats||2} seats</small></strong><div className="rc-time-track">{filtered.filter(r=>activeStatus(r)&&(r.tableId===t.id||r.table===t.name)).map(r=>{const start=bookingStart(r),mins=dateTime(selectedDate,"09:00").getTime(),left=Math.max(0,(start-mins)/((26*30)*60000)*100),width=Math.max(2,Math.min(100-left,(Number(r.duration||75)/(26*30))*100));return <button key={r.id} className={"rc-booking "+(r.status||"booked")} style={{left:left+"%",width:width+"%"}} onClick={()=>setSelectedId(r.id)} title={r.guestName+" · "+r.time+" · "+r.partySize+" pax"}>{r.guestName} · {r.partySize}</button>;})}</div></div>):<p className="rc-empty">No table pools configured yet. Existing reservations remain in the ledger.</p>}
        </div></div>}
        {view==="capacity"&&<div className="rc-capacity-grid">{capacitySlots.map(slot=>{const start=dateTime(selectedDate,slot).getTime(),end=start+30*60000;const covers=dayBookings.filter(r=>activeStatus(r)&&bookingStart(r)<end&&bookingEnd(r)>start).reduce((n,r)=>n+Number(r.partySize||0),0);const remaining=Math.max(0,capacity-covers);return <article key={slot}><span>{slot}</span><b>{remaining} seats</b><small>{covers} / {capacity} held</small><i><em style={{width:(capacity?Math.min(100,covers/capacity*100):0)+"%"}}/></i></article>;})}</div>}
        <div className="rc-list-foot"><span>{filtered.length} shown · live Firestore listener</span><button onClick={exportManifest}><Download size={14}/> Export daily manifest</button><button onClick={()=>navigate("guests","Tables & Floor Plan")}><Utensils size={14}/> Tables & floor plan</button></div>
      </div>
      <aside className="rc-inspector">
        {!selected?<div className="rc-empty-inspector"><CalendarDays size={25}/><b>Select a reservation</b><span>Guest, seating, pre-order and settlement context will appear here.</span></div>:<>
          <div className="rc-inspector-head"><div><small>BOOKING REFERENCE</small><h2>{selected.bookingId||selected.reservationId||("RSV-"+selected.id.slice(-7).toUpperCase())}</h2><span className={"rc-status "+(selected.status||"booked")}>{statusLabel(selected.status)}</span></div><button onClick={()=>setSelectedId("")} aria-label="Clear selection"><X size={16}/></button></div>
          <div className="rc-inspector-actions"><button onClick={()=>openEdit(selected)} disabled={busy||["seated","completed","cancelled","no_show"].includes(selected.status)} >Edit booking</button><button disabled={busy||["booked","arrived"].includes(selected.status||"booked")} onClick={()=>changeStatus(selected,"booked")}>Confirm</button><button disabled={busy||!["booked","arrived"].includes(selected.status||"booked")} onClick={()=>changeStatus(selected,"arrived")}>Check-in</button><button disabled={busy||selected.status==="seated"} onClick={()=>seatNow(selected)}>Seat now</button>{selected.status==="seated"&&<button className="rc-primary" disabled={busy||!!selected.salesOrderId} onClick={()=>startPOSOrder(selected)}>{selected.salesOrderId?"POS order linked":"Start POS order"}</button>}<button disabled title="Manager PIN / RBAC approval is not connected">Cancel</button><button disabled title="Manager PIN / RBAC approval is not connected">No-show</button></div>
          <p className="rc-note"><ShieldAlert size={13}/> Cancel / no-show, deposit refunds and rule overrides require manager PIN / RBAC workflows not currently connected; historical records remain untouched.</p>
          <section><h3>Guest & loyalty</h3><div className="rc-guest-card"><b>{selected.guestName||"Guest"}</b><span>{selected.phone||"No phone"} {selected.email?"· "+selected.email:""}</span><small>{linkedGuest?"Linked customer profile":"No linked customer profile"}</small><div><strong>{visitCount}</strong><small>Recorded visits</small><strong>{points}</strong><small>Loyalty points</small></div>{linkedGuest?.dietaryNotes&&<p className="rc-warning"><AlertTriangle size={13}/>{linkedGuest.dietaryNotes}</p>}{linkedGuest?.allergies&&<p className="rc-warning"><AlertTriangle size={13}/>Allergies: {linkedGuest.allergies}</p>}{guestReservations.filter(r=>r.status==="no_show").length>0&&<p className="rc-warning">Historical no-shows: {guestReservations.filter(r=>r.status==="no_show").length}</p>}</div></section>
          <section><h3>Seating & buffer</h3><div className="rc-detail-grid"><div><small>Requested</small><b>{selected.date} · {selected.time}</b></div><div><small>Duration</small><b>{selected.duration||75} min</b></div><div><small>Grace / late</small><b>{selected.graceMinutes??10} min</b></div><div><small>Zone</small><b>{selected.zone||"Main Dining"}</b></div></div><label className="rc-table-select">Assigned table<select value={tableChoice} onChange={e=>setTableChoice(e.target.value)}><option value="">Unassigned pool</option>{tables.filter(t=>["available","reserved"].includes(t.status||"available")||t.id===tableChoice).map(t=><option key={t.id} value={t.id}>{t.name} · {t.seats||2} seats · {t.zoneId||"Main Dining"}</option>)}</select></label><p className="rc-note">{selected.notes||"No host note recorded."}</p></section>
          <section><h3>Pre-orders & prep handoff</h3>{selectedPreorders.length?selectedPreorders.map((p,i)=><div className="rc-line" key={i}><span>{p.name||p.productName||p.title||"Catalog item"} × {p.quantity||1}</span><b>{p.lineTotal?money(p.lineTotal):""}</b></div>):<p className="rc-muted">No advance items attached.</p>}<button className="rc-secondary" onClick={()=>navigate("sales","Prep & Batch Lists")}>Open prep forecast</button><p className="rc-note">Advance items are displayed from saved reservation fields only. No KDS ticket is fired before seating or POS acceptance.</p></section>
          <section><h3>Deposit & settlement</h3><div className="rc-detail-grid"><div><small>Deposit recorded</small><b>{money(selected.depositAmount||selected.deposit||0)}</b></div><div><small>Method</small><b>{selected.depositMethod||selected.paymentMethod||"—"}</b></div><div><small>Reference</small><b>{selected.depositReference||"—"}</b></div><div><small>Verification</small><b>{selected.depositStatus||"Not recorded"}</b></div></div><p className="rc-note">Payment capture, verification, refunds and applying deposits to a POS check are not connected in this workspace.</p></section>
          <section><h3>Audit & communication trail</h3><div className="rc-events">{[["Created",selected.createdAt],["Confirmed",selected.confirmedAt],["Checked in",selected.arrivedAt],["Seated",selected.seatedAt],["Completed",selected.completedAt],["Last updated",selected.updatedAt]].filter(x=>x[1]).map(([label,value])=><div key={label}><i/><span><b>{label}</b><small>{when(value)}</small></span></div>)}<small>Created by {selected.createdBy||"—"} · Updated by {selected.updatedBy||"—"}</small></div></section>
        </>}
      </aside>
    </section>
    <footer className="rc-dock"><div><b>{dayBookings.length} bookings</b><small>Daily host manifest</small></div><div><button onClick={exportManifest}><Download size={14}/> Export manifest</button><button disabled title="Messaging integration is not connected"><ExternalLink size={14}/> Send reminder batch</button></div><div><button onClick={()=>navigate("sales","Prep & Batch Lists")}>Open Prep & Batch Lists</button><span><i/> {capacity?Math.max(0,capacity-totalCovers)+" seats unallocated":"No table capacity configured"}</span></div><small>Last sync: {lastSync?lastSync.toLocaleTimeString("en-PH"):"Connecting…"}</small></footer>

    {showCreate&&<div className="rc-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setShowCreate(false);}}><form className="rc-modal" onSubmit={createReservation}>
      <header><div><small>RESERVATION WORKSPACE</small><h2>{editingId?"Edit reservation":"Create reservation"}</h2></div><button type="button" onClick={()=>setShowCreate(false)} aria-label="Close"><X size={18}/></button></header>
      <label>Existing guest profile<select value={form.guestId} onChange={e=>{const g=guests.find(x=>x.id===e.target.value);setForm(f=>({...f,guestId:e.target.value,guestName:g?.name||f.guestName,phone:g?.phone||f.phone,email:g?.email||f.email}));}}><option value="">Quick entry / unlinked guest</option>{guests.map(g=><option key={g.id} value={g.id}>{guestLabel(g)} {g.phone?"· "+g.phone:""}</option>)}</select></label>
      <label>Guest name<input required value={form.guestName} onChange={e=>setForm({...form,guestName:e.target.value})}/></label>
      <div className="rc-form-grid"><label>Phone<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label><label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label></div>
      <div className="rc-form-grid"><label>Date<input required type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label><label>Time<input required type="time" value={form.time} onChange={e=>setForm({...form,time:e.target.value})}/></label></div>
      <div className="rc-form-grid"><label>Party size<input required min="1" type="number" value={form.partySize} onChange={e=>setForm({...form,partySize:e.target.value})}/></label><label>Turnaround<select value={form.duration} onChange={e=>setForm({...form,duration:e.target.value})}><option value="60">60 minutes</option><option value="75">75 minutes</option><option value="90">90 minutes</option><option value="120">120 minutes</option></select></label></div>
      <div className="rc-form-grid"><label>Zone<select value={form.zone} onChange={e=>setForm({...form,zone:e.target.value})}>{["Main Dining","Counter / Bar","Al Fresco / Outdoor","Takeout Waiting","Delivery Staging"].map(x=><option key={x}>{x}</option>)}</select></label><label>Table<select value={form.table} onChange={e=>setForm({...form,table:e.target.value})}><option value="">Unassigned pool</option>{tables.filter(t=>(t.status||"available")==="available"&&Number(t.seats||2)>=Number(form.partySize||1)).map(t=><option key={t.id} value={t.id}>{t.name} · {t.seats||2} seats</option>)}</select></label></div>
      <div className="rc-form-grid"><label>Booking source<select value={form.source} onChange={e=>setForm({...form,source:e.target.value})}><option value="phone">Phone</option><option value="walk-in">Walk-in</option><option value="facebook">Messenger / Facebook</option><option value="website">Web / Online</option><option value="partner">Partner</option></select></label><label>Tags<input value={form.tags} onChange={e=>setForm({...form,tags:e.target.value})} placeholder="Birthday, allergy alert…"/></label></div>
      <label>Host notes<textarea rows="3" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label>
      <footer><button type="button" className="rc-secondary" onClick={()=>setShowCreate(false)}>Close</button><button className="rc-primary" disabled={busy}><Plus size={15}/> {busy?"Saving…":editingId?"Save changes":"Save reservation"}</button></footer>
    </form></div>}
  </main>;
}
