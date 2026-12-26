import React,{useEffect,useMemo,useState} from "react";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import {addDoc,collection,doc,onSnapshot,runTransaction,serverTimestamp,updateDoc} from "firebase/firestore";
import {Armchair,Users,Clock3,Wallet,CalendarClock,Brush,Search,Grid3X3,Map,Move,Plus,RefreshCw,ReceiptText,ChefHat,ArrowLeftRight,CheckCircle2,AlertTriangle,Maximize2,CalendarDays,PanelRight,Utensils,DoorOpen,Store,SlidersHorizontal,RotateCcw,ClipboardList} from "lucide-react";
import "./tables-floor-command.css";

const STORE = STORE_ID;
const guestPath = ["stores", STORE_ID, "guests"];
const tablesRef=()=>collection(db,...guestPath,"tables","records");
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const ms=v=>v?.toMillis?.()||0;
const stamp=v=>v?.toDate?.()?.toLocaleString("en-PH",{dateStyle:"medium",timeStyle:"short"})||"—";
const zones=["Main Dining","Counter / Bar Rail","Outdoor / Patio","Private / Group Area"];
const zoneAliases={"Counter / Bar Rail":["Counter / Bar","Counter / Bar Rail"],"Outdoor / Patio":["Al Fresco / Outdoor","Outdoor / Patio"]};
const activeStates=["occupied","food_in_progress","served","awaiting_payment","bill_requested"];
const cleanStates=["ready","done","bumped","completed"];
const isOpen=o=>!["paid","settled","completed","closed","voided","refunded","cancelled"].includes(String(o.status||o.paymentStatus||"open").toLowerCase());
const amount=o=>Number(o.net_amount??o.netTotal??o.total??o.grandTotal??0);
const elapsed=(now,at)=>{const n=Math.max(0,Math.floor((now-ms(at))/60000));return n<60?n+"m":Math.floor(n/60)+"h "+n%60+"m";};
const initials=s=>String(s||"").trim().split(/\s+/).map(x=>x[0]).join("").slice(0,2).toUpperCase();

export default function TablesFloorPlan(){
 const [tables,setTables]=useState([]),[sales,setSales]=useState([]),[kitchen,setKitchen]=useState([]),[reservations,setReservations]=useState([]),[waitlist,setWaitlist]=useState([]),[members,setMembers]=useState([]);
 const [zone,setZone]=useState(zones[0]),[mode,setMode]=useState("map"),[filter,setFilter]=useState("all"),[selectedId,setSelectedId]=useState(""),[search,setSearch]=useState("");
 const [serverOverlay,setServerOverlay]=useState(true),[checkOverlay,setCheckOverlay]=useState(true),[zoom,setZoom]=useState(1),[layoutEdit,setLayoutEdit]=useState(false),[layoutDraft,setLayoutDraft]=useState({}),[drag,setDrag]=useState(null);
 const [seatOpen,setSeatOpen]=useState(false),[pax,setPax]=useState("2"),[guestName,setGuestName]=useState(""),[serverId,setServerId]=useState(""),[allergy,setAllergy]=useState("");
 const [newTableOpen,setNewTableOpen]=useState(false),[newName,setNewName]=useState(""),[newSeats,setNewSeats]=useState("2"),[newShape,setNewShape]=useState("round");
 const [destination,setDestination]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[now,setNow]=useState(Date.now()),[lastSync,setLastSync]=useState(Date.now());

 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(timer);},[]);
 useEffect(()=>{
  const streams=[
   [tablesRef(),setTables,"Tables"],
   [collection(db,"stores",STORE,"sales"),setSales,"Sales"],
   [collection(db,"stores",STORE,"kitchen"),setKitchen,"Kitchen"],
   [collection(db,...guestPath,"reservations","records"),setReservations,"Reservations"],
   [collection(db,...guestPath,"waitlist","records"),setWaitlist,"Waitlist"]
  ];
  const unsub=streams.map(([ref,set,label])=>onSnapshot(ref,s=>{set(s.docs.map(d=>({id:d.id,...d.data()})));setLastSync(Date.now());},e=>setError(label+" data: "+e.message)));
  let stopStaff=()=>{};
  const uid=auth.currentUser?.uid;
  const stopMe=uid?onSnapshot(doc(db,"stores",STORE,"members",uid),snap=>{
   const mine=snap.exists()?{id:snap.id,...snap.data()}:null;
   setMembers(mine?[mine]:[]);
   if(mine?.role==="owner"){
    stopStaff();
    stopStaff=onSnapshot(collection(db,"stores",STORE,"members"),all=>setMembers(all.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Staff data: "+e.message));
   }
  },e=>setError("Staff profile: "+e.message)):()=>{};
  return()=>{unsub.forEach(fn=>fn());stopMe();stopStaff();};
 },[]);

 const me=members.find(m=>m.id===auth.currentUser?.uid);
 const canManage=me?.active===true&&["owner","manager","admin","shift_supervisor"].includes(String(me.role||"").toLowerCase());
 const openSales=useMemo(()=>sales.filter(isOpen),[sales]);
 const zoneTables=tables.filter(t=>(zoneAliases[zone]||[zone]).includes(t.zoneId||"Main Dining"));
 const checksFor=t=>openSales.filter(o=>o.tableId===t.id||String(o.tableNumber||o.table||"").toLowerCase()===String(t.name||"").toLowerCase());
 const ticketsFor=t=>kitchen.filter(k=>k.tableId===t.id||String(k.tableNumber||k.table||"").toLowerCase()===String(t.name||"").toLowerCase()||checksFor(t).some(o=>o.id===(k.salesOrderId||k.orderId)));
 const selected=tables.find(t=>t.id===selectedId)||zoneTables[0]||null;
 const selectedChecks=selected?checksFor(selected):[];
 const selectedTickets=selected?ticketsFor(selected):[];
 const today=new Date().toLocaleDateString("en-CA");
 const upcoming=reservations.filter(r=>!["cancelled","no_show","completed","seated"].includes(String(r.status||"").toLowerCase())&&String(r.date||"")>=today);
 const waiting=waitlist.filter(w=>["waiting","held","hold"].includes(String(w.status||"").toLowerCase()));
 const visible=zoneTables.filter(t=>{
  const status=String(t.status||"available").toLowerCase();
  const match=filter==="all"||(filter==="occupied"?activeStates.includes(status):filter==="reserved"?status==="reserved"||upcoming.some(r=>r.tableId===t.id||r.table===t.name):filter==="bill_requested"?status==="bill_requested"||checksFor(t).some(o=>o.billRequested):filter==="dirty"?["dirty","needs_cleaning","turnover"].includes(status):filter==="blocked"?["blocked","out_of_service"].includes(status):status===filter);
  const hay=[t.name,t.serverName,t.assignedServer,t.currentGuestName].join(" ").toLowerCase();
  return match&&(!search||hay.includes(search.toLowerCase()));
 });
 const occupied=tables.filter(t=>activeStates.includes(String(t.status||"").toLowerCase())).length;
 const covers=tables.reduce((n,t)=>n+Number(t.currentGuestCount||0),0);
 const capacity=tables.reduce((n,t)=>n+Number(t.seats||2),0);
 const turnover=tables.filter(t=>["dirty","needs_cleaning","turnover"].includes(String(t.status||"").toLowerCase())).length;
 const dineIn=openSales.filter(o=>String(o.serviceType||o.channel||"").toLowerCase().includes("dine"));
 const dineRevenue=dineIn.reduce((n,o)=>n+amount(o),0);
 const seated=tables.filter(t=>activeStates.includes(String(t.status||"").toLowerCase())&&t.seatedAt);
 const avgTurn=seated.length?Math.round(seated.reduce((n,t)=>n+(now-ms(t.seatedAt))/60000,0)/seated.length):0;
 const run=async(fn,success)=>{setBusy(true);setError("");setNotice("");try{await fn();setNotice(success);return true;}catch(e){setError(e.message||"The action could not be completed.");return false;}finally{setBusy(false);}};
 const goPOS=()=>{const p=new URLSearchParams(location.search);p.set("section","sales");p.set("module","Point of Sale (POS)");history.pushState({},"",location.pathname+"?"+p);dispatchEvent(new PopStateEvent("popstate"));};
 async function createTable(e){
  e.preventDefault();if(!canManage)return setError("Manager permission is required.");
  if(!newName.trim())return setError("Enter a table name.");
  const ok=await run(()=>addDoc(tablesRef(),{name:newName.trim(),seats:Math.max(1,Number(newSeats)||2),shape:newShape,status:"available",zoneId:zone,x:120+(zoneTables.length%5)*145,y:100+(Math.floor(zoneTables.length/5)%3)*120,createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""}),"New table created.");
  if(!ok)return;setNewTableOpen(false);setNewName("");
 }
 async function seatParty(e,openAfter=false){
  e.preventDefault();if(!selected||!canManage)return setError("Supervisor permission is required.");
  if(Number(pax)<1||Number(pax)>Number(selected.seats||2))return setError("Party size must fit the table capacity.");
  const ok=await run(()=>runTransaction(db,async tx=>{
   const ref=doc(tablesRef(),selected.id),snap=await tx.get(ref);
   if(!snap.exists()||!["available","reserved"].includes(String(snap.data().status||"available")))throw Error("This table is no longer available.");
   const member=members.find(m=>m.id===serverId);
   tx.update(ref,{status:"occupied",currentGuestName:guestName.trim()||null,currentGuestCount:Number(pax),serverId:serverId||null,serverName:member?.displayName||member?.name||member?.fullName||null,assignedServer:member?.displayName||member?.name||null,allergyNote:allergy.trim()||null,seatedAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""});
  }),selected.name+" seated. Open POS to start a check.");
  if(!ok)return;setSeatOpen(false);setGuestName("");setAllergy("");if(openAfter)goPOS();
 }
 async function changeStatus(table,status){
  if(!canManage)return setError("Supervisor permission is required.");
  if(status==="available")return markClean(table);
  if(checksFor(table).length||ticketsFor(table).some(k=>!cleanStates.includes(String(k.status||"").toLowerCase())))return setError("Open checks or unfinished kitchen tickets prevent changing this table status.");
  await run(()=>updateDoc(doc(tablesRef(),table.id),{status,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||"",actorUid:auth.currentUser?.uid||""}),table.name+" status updated.");
 }
 async function markClean(table){
  if(!canManage)return setError("Supervisor permission is required.");
  if(checksFor(table).length||ticketsFor(table).some(k=>!cleanStates.includes(String(k.status||"").toLowerCase())))return setError("Open checks or unfinished kitchen tickets prevent table reset.");
  await run(()=>updateDoc(doc(tablesRef(),table.id),{status:"available",currentGuestName:null,currentGuestCount:0,seatedAt:null,allergyNote:null,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||"",actorUid:auth.currentUser?.uid||""}),table.name+" is ready for seating.");
 }
 async function transferTable(){
  if(!selected||!destination||!canManage)return setError("Choose a destination and confirm manager permission.");
  const to=tables.find(t=>t.id===destination);
  if(!to||!selectedChecks.length)return setError("No open check or destination table was found.");
  const ok=await run(()=>runTransaction(db,async tx=>{
   const fromRef=doc(tablesRef(),selected.id),toRef=doc(tablesRef(),to.id);
   const [fromSnap,toSnap]=await Promise.all([tx.get(fromRef),tx.get(toRef)]);
   const actorUid=auth.currentUser?.uid||"",now=serverTimestamp();
   if(!fromSnap.exists()||!toSnap.exists()||!["available","reserved"].includes(String(toSnap.data().status||"available")))throw Error("Destination table is no longer available.");
   for(const order of selectedChecks)tx.update(doc(collection(db,"stores",STORE,"sales"),order.id),{tableId:to.id,tableNumber:to.name,table:to.name,updatedAt:now,updatedBy:actorUid,actorUid});
   for(const ticket of selectedTickets)tx.update(doc(collection(db,"stores",STORE,"kitchen"),ticket.id),{tableId:to.id,tableNumber:to.name,table:to.name,updatedAt:now,updatedBy:actorUid,actorUid});
   const data=fromSnap.data();
   tx.update(toRef,{status:"occupied",currentGuestName:data.currentGuestName||null,currentGuestCount:data.currentGuestCount||0,seatedAt:data.seatedAt||serverTimestamp(),serverId:data.serverId||null,serverName:data.serverName||null,allergyNote:data.allergyNote||null,updatedAt:now,updatedBy:actorUid,actorUid});
   tx.update(fromRef,{status:"available",currentGuestName:null,currentGuestCount:0,seatedAt:null,serverId:null,serverName:null,allergyNote:null,updatedAt:now,updatedBy:actorUid,actorUid});
   tx.set(doc(collection(db,"stores",STORE,"auditLogs")),buildAuditRecord({action:"table_transfer",action_type:"table_transfer",entityType:"table",entityId:selected.id,from_table_id:selected.id,to_table_id:to.id,order_ids:selectedChecks.map(o=>o.id),actorUid,sourceModule:"guests",details:{fromTableId:selected.id,toTableId:to.id,orderIds:selectedChecks.map(o=>o.id)},createdAt:now}));
  }),"Open checks and linked kitchen tickets transferred to "+to.name+".");
  if(!ok)return;setDestination("");
 }
 async function saveLayout(){
  if(!canManage)return setError("Layout publishing is restricted to supervisors and managers.");
  const ok=await run(()=>Promise.all(Object.entries(layoutDraft).map(([id,point])=>updateDoc(doc(tablesRef(),id),{...point,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}))),"Floor layout published.");
  if(!ok)return;setLayoutDraft({});setLayoutEdit(false);setMode("map");
 }
 async function batchClean(){
  const eligible=tables.filter(t=>["dirty","needs_cleaning","turnover"].includes(String(t.status||"").toLowerCase())&&!checksFor(t).length&&!ticketsFor(t).some(k=>!cleanStates.includes(String(k.status||"").toLowerCase())));
  if(!canManage)return setError("Supervisor permission is required.");
  await run(()=>Promise.all(eligible.map(t=>updateDoc(doc(tablesRef(),t.id),{status:"available",currentGuestName:null,currentGuestCount:0,seatedAt:null,allergyNote:null,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}))),eligible.length+" eligible tables marked ready.");
 }
 async function markBillRequested(){
  if(!selected||!canManage)return setError("Supervisor permission is required.");
  await run(()=>updateDoc(doc(tablesRef(),selected.id),{status:"bill_requested",billRequested:true,billRequestedAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}),"Bill request flagged on "+selected.name+".");
 }
 async function releaseHold(reservation,status){
  if(!canManage)return setError("Supervisor permission is required.");
  await run(()=>updateDoc(doc(collection(db,...guestPath,"reservations","records"),reservation.id),{status,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}),"Reservation marked "+status.replace("_"," ")+".");
 }
 const getPoint=e=>{const el=e.currentTarget.closest(".fp-map");const rect=el.getBoundingClientRect();return{x:(e.clientX-rect.left)*1000/rect.width,y:(e.clientY-rect.top)*560/rect.height};};
 function beginDrag(e,t){if(!layoutEdit||!canManage)return;e.preventDefault();const p=getPoint(e);setDrag({id:t.id,dx:p.x-Number(t.x??120),dy:p.y-Number(t.y??100)});}
 function dragMove(e){if(!drag)return;const p=getPoint(e);const snap=n=>Math.round(n/10)*10;setLayoutDraft(d=>({...d,[drag.id]:{x:Math.max(40,Math.min(960,snap(p.x-drag.dx))),y:Math.max(40,Math.min(520,snap(p.y-drag.dy)))}}));}
 const currentServer=members.find(m=>m.id===(serverId||selected?.serverId));
 const selectedReservation=selected&&upcoming.find(r=>r.tableId===selected.id||r.table===selected.name);
 const selectedWait=selected&&waiting.find(w=>w.tableId===selected.id||w.table===selected.name);
 const filters=[["all","All"],["available","Available"],["occupied","Occupied"],["reserved","Reserved / incoming"],["bill_requested","Bill requested"],["dirty","Needs cleaning"],["blocked","Blocked"]];
 return <main className="floor-command">
  <header className="floor-header">
   <div className="floor-brand"><span className="floor-eyebrow">BURGR LABB · GUEST OPERATIONS</span><h1>Tables & Floor Plan</h1><p>Seating control, table turnover and live check coordination.</p></div>
   <div className="floor-header-tools"><span className="floor-live"><i/> LIVE DATA <b>{new Date(now).toLocaleTimeString("en-PH",{hour:"2-digit",minute:"2-digit"})}</b></span><button className="floor-icon-btn" onClick={()=>{setZoom(1);setFilter("all");setSearch("");}} title="Reset view"><RotateCcw size={16}/></button><button className="floor-primary" onClick={goPOS}><ReceiptText size={15}/> Open POS</button></div>
  </header>
  {error&&<div className="floor-alert is-error"><AlertTriangle size={15}/>{error}</div>}
  {notice&&<div className="floor-alert"><CheckCircle2 size={15}/>{notice}</div>}
  <section className="floor-controlbar">
   <div className="floor-zones" role="tablist" aria-label="Floor zones">{zones.map(z=><button key={z} className={zone===z?"is-active":""} onClick={()=>{setZone(z);setSelectedId("");}}>{z}</button>)}</div>
   <div className="floor-view-switch"><button className={mode==="map"?"is-active":""} onClick={()=>setMode("map")}><Map size={14}/> Floor map</button><button className={mode==="list"?"is-active":""} onClick={()=>setMode("list")}><Grid3X3 size={14}/> Grid / list</button><button className={mode==="editor"?"is-active":""} onClick={()=>{if(!canManage)return setError("Layout editor is manager restricted.");setMode("editor");setLayoutEdit(true);}}><Move size={14}/> Layout editor</button></div>
   <div className="floor-map-tools"><button onClick={()=>setZoom(z=>Math.max(.7,z-.1))}>−</button><span>{Math.round(zoom*100)}%</span><button onClick={()=>setZoom(z=>Math.min(1.4,z+.1))}>+</button><button onClick={()=>setZoom(1)}><Maximize2 size={14}/> Fit</button></div>
  </section>
  <section className="floor-kpis">
   <article><span><Users size={14}/> Occupancy & covers</span><strong>{occupied}<small> / {tables.length}</small></strong><em>{covers} guests seated · {capacity} total seats</em></article>
   <article><span><Wallet size={14}/> Open dine-in revenue</span><strong>{money(dineRevenue)}</strong><em>{dineIn.length} unsettled checks</em></article>
   <article><span><Clock3 size={14}/> Average turn time</span><strong>{avgTurn}<small> min</small></strong><em>Average elapsed seating time</em></article>
   <article><span><CalendarClock size={14}/> Upcoming holds</span><strong>{upcoming.length+waiting.length}</strong><em>{upcoming.length} reservations · {waiting.length} waiting</em></article>
   <article><span><Brush size={14}/> Turnover pending</span><strong>{turnover}</strong><em>Awaiting bussing and reset</em></article>
  </section>
  <section className="floor-filterbar">
   <div className="floor-status-pills">{filters.map(([key,label])=><button key={key} className={filter===key?"is-active":""} onClick={()=>setFilter(key)}>{label}</button>)}</div>
   <div className="floor-toggles"><label><input type="checkbox" checked={serverOverlay} onChange={e=>setServerOverlay(e.target.checked)}/> Server overlay</label><label><input type="checkbox" checked={checkOverlay} onChange={e=>setCheckOverlay(e.target.checked)}/> Check / KDS</label></div>
  </section>
  <section className="floor-workspace">
   <section className="floor-map-panel">
    <div className="floor-panel-heading"><div><span className="floor-eyebrow">LIVE FLOOR</span><h2>{zone}<small>{visible.length} visible / {zoneTables.length} tables</small></h2></div><label className="floor-search"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Find table or server"/></label></div>
    {mode==="list"?<div className="floor-list">
     <div className="floor-list-head"><span>Table</span><span>Guests</span><span>Status</span><span>Server / elapsed</span><span>Check total</span></div>
     {visible.map(t=><button key={t.id} className={selected?.id===t.id?"is-selected":""} onClick={()=>setSelectedId(t.id)}><b>{t.name}</b><span>{t.currentGuestCount||0} / {t.seats||2}</span><em className={"state-"+(t.status||"available")}>{String(t.status||"available").replaceAll("_"," ")}</em><span>{t.serverName||t.assignedServer||"Unassigned"} · {t.seatedAt?elapsed(now,t.seatedAt):"—"}</span><strong>{money(checksFor(t).reduce((n,o)=>n+amount(o),0))}</strong></button>)}
     {!visible.length&&<p className="floor-empty-inline">No tables match this filter.</p>}
    </div>:<div className="floor-map-scroll"><div className="fp-map" style={{transform:"scale("+zoom+")"}} onPointerMove={dragMove} onPointerUp={()=>setDrag(null)} onPointerCancel={()=>setDrag(null)}>
     <div className="fp-fixture fp-entry"><DoorOpen size={15}/> HOST / ENTRY</div><div className="fp-fixture fp-counter"><Store size={15}/> POS COUNTER</div><div className="fp-fixture fp-expo"><Utensils size={15}/> EXPO / PICKUP</div><div className="fp-fixture fp-restroom">RESTROOMS</div><div className="fp-pillar fp-pillar-one"/><div className="fp-pillar fp-pillar-two"/><div className="fp-wall fp-wall-one"/><div className="fp-wall fp-wall-two"/>
     {visible.map((t,i)=>{const draft=layoutDraft[t.id],x=draft?.x??Number(t.x??120+(i%5)*170),y=draft?.y??Number(t.y??110+Math.floor(i/5)*130),orders=checksFor(t),tickets=ticketsFor(t),hold=upcoming.find(r=>r.tableId===t.id||r.table===t.name),kdsState=tickets.map(k=>k.status||"queued").join(" / ");return <button key={t.id} className={"fp-table "+(t.shape||"round")+" state-"+(t.status||"available")+(selected?.id===t.id?" is-selected":"")+(layoutEdit?" can-drag":"")} style={{left:x/10+"%",top:y/5.6+"%"}} onClick={()=>setSelectedId(t.id)} onPointerDown={e=>beginDrag(e,t)}><b>{t.name}</b><span>{t.currentGuestCount||0} / {t.seats||2} pax</span><em>{String(t.status||"available").replaceAll("_"," ")}</em><small>{t.seatedAt?elapsed(now,t.seatedAt):"Ready"}</small>{serverOverlay&&(t.serverName||t.assignedServer)&&<i>{initials(t.serverName||t.assignedServer)}</i>}{checkOverlay&&<strong>{orders.length?orders.length+" check(s)":tickets.length+" KDS"} · {money(orders.reduce((n,o)=>n+amount(o),0))}</strong>}{checkOverlay&&tickets.length>0&&<mark><ChefHat size={10}/> {kdsState}</mark>}{hold&&<mark><CalendarClock size={10}/> Hold {hold.time||hold.date||"incoming"}</mark>}{t.allergyNote&&<mark><AlertTriangle size={10}/> Allergy</mark>}{orders.some(o=>o.billRequested)||t.billRequested&&<mark>Bill requested</mark>}</button>;})}
     {!visible.length&&<div className="floor-map-empty">No live table records in this zone yet.</div>}
    </div></div>}
    <div className="floor-map-footer"><span>{layoutEdit?"Drag tables to reposition · changes remain draft until published":"Select a table to inspect and operate"}</span>{layoutEdit&&<div><button onClick={()=>{setLayoutDraft({});setLayoutEdit(false);setMode("map");}}>Discard draft</button><button className="floor-primary" disabled={busy} onClick={saveLayout}>Save / publish layout</button></div>}</div>
   </section>
   <aside className="floor-inspector">
    {!selected?<div className="floor-inspector-empty"><PanelRight size={24}/><b>Select a table</b><span>Table details and service actions will appear here.</span></div>:<>
     <div className="floor-inspector-top"><div><span className="floor-eyebrow">TABLE / CHECK INSPECTOR</span><h2>{selected.name}</h2><p>{selected.zoneId||"Main Dining"} <i/> {selected.seats||2} seats <i/> {selected.currentGuestCount||0} pax</p></div><em className={"state-"+(selected.status||"available")}>{String(selected.status||"available").replaceAll("_"," ")}</em></div>
     <div className="floor-inspector-actions"><button className="floor-primary" onClick={goPOS}><ReceiptText size={14}/> Open in POS</button><button disabled={!canManage||!["available","reserved"].includes(selected.status||"available")} onClick={()=>{setPax("2");setServerId(selected.serverId||"");setSeatOpen(true);}}><Users size={14}/> Seat party</button></div>
     <div className="floor-inspector-field"><label>Table status</label><select value={selected.status||"available"} disabled={!canManage||busy} onChange={e=>changeStatus(selected,e.target.value)}>{["available","occupied","food_in_progress","served","awaiting_payment","bill_requested","dirty","reserved","blocked","out_of_service"].map(s=><option key={s} value={s}>{s.replaceAll("_"," ")}</option>)}</select></div>
     <div className="floor-inspector-field"><label>Assigned server</label><div className="floor-inline-field"><select value={serverId||selected.serverId||""} onChange={e=>setServerId(e.target.value)} disabled={!canManage}><option value="">Unassigned</option>{members.filter(m=>m.active!==false).map(m=><option key={m.id} value={m.id}>{m.displayName||m.name||m.fullName||m.id}</option>)}</select><button disabled={!canManage||busy} onClick={()=>{const m=members.find(x=>x.id===serverId);run(()=>updateDoc(doc(tablesRef(),selected.id),{serverId:serverId||null,serverName:m?.displayName||m?.name||m?.fullName||null,assignedServer:m?.displayName||m?.name||m?.fullName||null,updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""}),"Server assignment saved.");}}>Assign</button></div>
     {currentServer&&<small className="floor-helper">Assigned to {currentServer.displayName||currentServer.name||currentServer.fullName||"team member"}</small>}</div>
     <section className="floor-inspector-section"><h3>Active checks <span>{selectedChecks.length}</span></h3>{selectedChecks.length?selectedChecks.map(o=><article key={o.id}><div><b>{o.orderNumber||o.queueNumber||o.id}</b><small>{(o.items||o.lines||[]).map(x=>x.name||x.productName||"Item").slice(0,3).join(", ")||"Open check"} · {o.status||"Open"}</small></div><strong>{money(amount(o))}</strong></article>):<p>No open checks linked to this table.</p>}</section>
     <section className="floor-inspector-section"><h3>Kitchen progress <span>{selectedTickets.length}</span></h3>{selectedTickets.length?selectedTickets.map(k=><article key={k.id}><div><b>{k.orderNumber||k.id}</b><small>{k.station||k.stationName||"Kitchen ticket"}</small></div><em>{k.status||"Queued"}</em></article>):<p>No linked KDS tickets.</p>}</section>
     <section className="floor-inspector-section"><h3>Reservation / waitlist</h3>{selectedReservation?<article><div><b>{selectedReservation.guestName||"Guest"} · {selectedReservation.partySize||2} pax</b><small>{selectedReservation.date||"—"} · {selectedReservation.time||"—"} · {selectedReservation.notes||"No notes"}</small></div><div className="floor-res-actions"><button onClick={()=>releaseHold(selectedReservation,"no_show")}>No-show</button><button onClick={()=>releaseHold(selectedReservation,"cancelled")}>Release hold</button></div></article>:selectedWait?<article><div><b>{selectedWait.guestName||"Walk-in"} · {selectedWait.partySize||2} pax</b><small>Waitlist · {stamp(selectedWait.joinedAt)}</small></div></article>:<p>No linked reservation or waitlist party.</p>}{selected.currentGuestName&&<small className="floor-helper">Current guest: {selected.currentGuestName}</small>}</section>
     {selected.allergyNote&&<div className="floor-alert is-warning"><AlertTriangle size={14}/>{selected.allergyNote}</div>}
     <section className="floor-inspector-section floor-operations"><h3>Floor operations</h3><div className="floor-inline-field"><select value={destination} onChange={e=>setDestination(e.target.value)}><option value="">Transfer check to…</option>{tables.filter(t=>t.id!==selected.id&&["available","reserved"].includes(t.status||"available")).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select><button disabled={!canManage||!destination||!selectedChecks.length||busy} onClick={transferTable}><ArrowLeftRight size={14}/> Transfer</button></div><div className="floor-operation-buttons"><button disabled={!canManage||busy||!selectedChecks.length} onClick={markBillRequested}><ReceiptText size={14}/> Request bill</button><button disabled={!canManage||busy||selectedChecks.length>0} onClick={()=>markClean(selected)}><Brush size={14}/> Mark clean / ready</button></div><p>Merge and split-check actions stay unavailable until POS supports safe atomic allocation. Transfers preserve existing order and kitchen-ticket IDs.</p></section>
    </>}
   </aside>
  </section>
  <footer className="floor-action-dock"><div className="floor-dock-group"><button onClick={()=>document.getElementById("floor-waitlist")?.scrollIntoView({behavior:"smooth"})}><Users size={15}/> Waitlist <b>{waiting.length}</b></button><button onClick={()=>document.getElementById("floor-reservations")?.scrollIntoView({behavior:"smooth"})}><CalendarDays size={15}/> Reservations <b>{upcoming.length}</b></button></div><div className="floor-dock-group"><button disabled={!canManage||busy} onClick={batchClean}><CheckCircle2 size={15}/> Batch mark clean</button><button onClick={()=>setNotice("Floor and POS use the same live Firestore table records.")}><RefreshCw size={15}/> Sync floor to POS</button><button disabled={!canManage} onClick={()=>setNewTableOpen(true)}><Plus size={15}/> Add table</button></div><span className="floor-sync-state"><i/> Synced {new Date(lastSync).toLocaleTimeString("en-PH",{hour:"2-digit",minute:"2-digit"})} · Offline queue status unavailable</span></footer>
  <section className="floor-lower-panels">
   <div id="floor-waitlist" className="floor-lower-card"><h3><Users size={15}/> Walk-in waitlist <b>{waiting.length}</b></h3>{waiting.length?waiting.map(w=><article key={w.id}><b>{w.guestName||"Guest"}</b><span>{w.partySize||2} pax · {w.zone||"Main Dining"} · {stamp(w.joinedAt)}</span></article>):<p>No active walk-in parties.</p>}</div>
   <div id="floor-reservations" className="floor-lower-card"><h3><CalendarDays size={15}/> Upcoming reservations <b>{upcoming.length}</b></h3>{upcoming.slice(0,5).map(r=><article key={r.id}><b>{r.guestName||"Guest"} · {r.partySize||2} pax</b><span>{r.date||"—"} · {r.time||"—"} · {r.status||"Reserved"}</span></article>)}{!upcoming.length&&<p>No upcoming reservation records.</p>}</div>
  </section>
  {seatOpen&&selected&&<div className="floor-modal-backdrop"><form className="floor-modal" onSubmit={e=>seatParty(e,false)}><header><span className="floor-eyebrow">SEATING ASSIGNMENT</span><h2>Seat party · {selected.name}</h2></header><label>Party size<input type="number" min="1" max={selected.seats||2} value={pax} onChange={e=>setPax(e.target.value)} required/></label><label>Guest name<input value={guestName} onChange={e=>setGuestName(e.target.value)} placeholder="Optional"/></label><label>Assign server<select value={serverId} onChange={e=>setServerId(e.target.value)}><option value="">Unassigned</option>{members.filter(m=>m.active!==false).map(m=><option key={m.id} value={m.id}>{m.displayName||m.name||m.fullName||m.id}</option>)}</select></label><label>Allergy / service note<textarea value={allergy} onChange={e=>setAllergy(e.target.value)} placeholder="Optional operational note"/></label><footer><button type="button" onClick={()=>setSeatOpen(false)}>Cancel</button><button className="floor-primary" disabled={busy}>Seat only</button><button type="button" className="floor-primary" disabled={busy} onClick={e=>seatParty(e,true)}>Seat & open POS</button></footer></form></div>}
  {newTableOpen&&<div className="floor-modal-backdrop"><form className="floor-modal" onSubmit={createTable}><header><span className="floor-eyebrow">FLOOR SETUP</span><h2>Add table · {zone}</h2></header><label>Table name<input value={newName} onChange={e=>setNewName(e.target.value)} required/></label><label>Seat capacity<input type="number" min="1" value={newSeats} onChange={e=>setNewSeats(e.target.value)}/></label><label>Table shape<select value={newShape} onChange={e=>setNewShape(e.target.value)}><option value="round">Round</option><option value="square">Square</option><option value="booth">Booth</option><option value="counter">Counter seat</option></select></label><footer><button type="button" onClick={()=>setNewTableOpen(false)}>Cancel</button><button className="floor-primary" disabled={busy}>Create table</button></footer></form></div>}
 </main>;
}