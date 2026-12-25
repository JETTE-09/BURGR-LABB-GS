import React,{useEffect,useMemo,useState} from "react";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { updateOrderStatusTransaction, updateKitchenItemStateTransaction, recallKitchenItemsTransaction } from "../services/orderTransactions.js";
import {collection,doc,onSnapshot,runTransaction,serverTimestamp,updateDoc} from "firebase/firestore";
import {AlertTriangle,Bell,BellOff,ChefHat,Clock3,Expand,Flame,GlassWater,LockKeyhole,Package,PackageCheck,Pause,Printer,RefreshCw,Search,ShieldAlert,Snowflake,Undo2,Utensils,Volume2,VolumeX,X} from "lucide-react";
import "./kds-display.css";
const STORE = STORE_ID;
const STATIONS=[["all","All / Expo",ChefHat],["grill","Grill",Flame],["fryer","Fryer",Utensils],["drinks","Drinks & Shakes",GlassWater],["cold","Cold / Prep",Snowflake],["packaging","Packaging",Package]];
const CHANNELS=["All","Dine-In","Takeout","Pickup","In-House Delivery","GrabFood","Foodpanda"];
const words=v=>String(v||"").toLowerCase(),ms=v=>v?.toMillis?.()||0;
const age=(t,now)=>{const start=ms(t.firedAt||t.acceptedAt||t.createdAt);return start?Math.max(0,Math.floor((now-start)/60000)):0};
function route(item,catalog){const p=catalog[item.productId||item.id]||{},v=words(item.station||item.kdsStation||p.kdsStation||p.station||p.stationRouting||p.prepStation),n=words([item.name,item.category,p.name,p.category].join(" "));
 if(/pack|expo|assembly/.test(v))return "packaging";if(/drink|bar/.test(v)||/drink|shake|soda|tea|coffee|juice/.test(n))return "drinks";
 if(/cold|prep|salad/.test(v)||/salad|lettuce|tomato/.test(n))return "cold";if(/fry|side/.test(v)||/fries|fry|ring|nugget|side/.test(n))return "fryer";return "grill";}
const channelOf=t=>t.channel||t.serviceType||"Dine-In";
export default function KitchenDisplay(){
 const [tickets,setTickets]=useState([]),[catalog,setCatalog]=useState({}),[station,setStation]=useState("all"),[channel,setChannel]=useState("All"),[search,setSearch]=useState("");
 const [now,setNow]=useState(Date.now()),[sound,setSound]=useState(false),[density,setDensity]=useState(4),[busy,setBusy]=useState(""),[error,setError]=useState(""),[recall,setRecall]=useState([]),[selected,setSelected]=useState(null);
 const [fullscreen,setFullscreen]=useState(false),[locked,setLocked]=useState(false),[show86,setShow86]=useState(false),[prepBuffer,setPrepBuffer]=useState(0),[muted,setMuted]=useState(false);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(timer)},[]);
 useEffect(()=>{const a=onSnapshot(collection(db,"stores",STORE,"kitchen"),s=>setTickets(s.docs.map(d=>({id:d.id,...d.data()})).filter(t=>!["completed","cancelled","collected"].includes(t.status))),e=>setError("Kitchen feed: "+e.message));
 const b=onSnapshot(collection(db,"stores",STORE,"inventory"),s=>{const m={};s.docs.forEach(d=>{const x=d.data();if(x.isMenuItem===true)m[d.id]={...x,id:d.id}});setCatalog(m)},e=>setError("Menu routing: "+e.message));return()=>{a();b()}},[]);
 const prepared=useMemo(()=>tickets.map(t=>({...t,_items:(t.items||t.ticketItems||[]).map((i,index)=>({...i,_index:index,_station:route(i,catalog),_status:t.kdsItemStates?.[String(index)]?.status||i.kdsStatus||i.status||"queued"}))})),[tickets,catalog]);
 const filtered=useMemo(()=>prepared.filter(t=>{const text=[t.orderNumber,t.queueNumber,t.queueReference,t.tableNumber,t.customerName,t.phone,t.externalReference].join(" ").toLowerCase();return(channel==="All"||words(channelOf(t))===words(channel))&&(!search||text.includes(search.toLowerCase())||t._items.some(i=>words(i.name).includes(search.toLowerCase())))}).map(t=>({...t,_items:station==="all"?t._items:t._items.filter(i=>i._station===station)})).filter(t=>t._items.length),[prepared,channel,search,station]);
 const ordered=[...filtered].sort((a,b)=>Number(b.priority==="rush"||b.isReFire)-Number(a.priority==="rush"||a.isReFire)||age(b,now)-age(a,now));
 const allItems=prepared.flatMap(t=>t._items.map(i=>({...i,ticket:t}))),held=allItems.filter(i=>i.hold||i.courseStatus==="hold"||i.fireAt),allergies=prepared.filter(t=>t.allergyAlerts||t.allergies||t._items.some(i=>i.allergy||i.allergens));
 const batch=Object.entries(allItems.filter(i=>station==="all"||i._station===station).reduce((o,i)=>{const k=i.shortName||i.kitchenName||i.name||"Menu item";o[k]=(o[k]||0)+Number(i.quantity||1);return o},{})).sort((a,b)=>b[1]-a[1]);
 const times=prepared.map(t=>age(t,now)),avg=times.length?Math.round(times.reduce((a,b)=>a+b,0)/times.length):0,late=times.filter(x=>x>=12).length;
 const stationCount=id=>prepared.reduce((n,t)=>n+t._items.filter(i=>i._station===id&&i._status!=="done").length,0);
 async function update(ticket,patch,index=null,itemPatch=null){
  setBusy(ticket.id);setError("");
  try{
   const actorUid=auth.currentUser?.uid||"";
   if(index!==null){
    await updateKitchenItemStateTransaction({
     db,store:STORE,orderId:ticket.id,index,status:itemPatch?.kdsStatus,
     actorUid,station:ticket._items?.find(item=>item._index===index)?._station||station
    });
   }else if(typeof patch.status==="string"){
    await updateOrderStatusTransaction({db,store:STORE,orderId:ticket.id,status:patch.status,actorUid});
   }else{
    const k=doc(db,"stores",STORE,"kitchen",ticket.id),s=doc(db,"stores",STORE,"sales",ticket.id);
    await runTransaction(db,async tx=>{
     const [ks,ss]=await Promise.all([tx.get(k),tx.get(s)]);
     if(!ks.exists())throw Error("Ticket no longer exists.");
     const now=serverTimestamp(),payload={...patch,updatedAt:now,updatedBy:actorUid,actorUid};
     tx.update(k,payload);
     if(ss.exists())tx.update(s,payload);
    });
   }
  }catch(e){setError(e.message)}finally{setBusy("")}
 }
 async function bump(t){
  try{
   const actorUid=auth.currentUser?.uid||"";
   if(t.status==="new")await updateOrderStatusTransaction({db,store:STORE,orderId:t.id,status:"preparing",actorUid});
   for(const i of t._items.filter(x=>x._status!=="done"&&!x.hold&&x.courseStatus!=="hold")){
    await updateKitchenItemStateTransaction({db,store:STORE,orderId:t.id,index:i._index,status:"done",actorUid,station:i._station});
   }
   setRecall(a=>[{id:t.id,number:t.orderNumber||t.queueNumber||t.id.slice(-6),station,at:Date.now()},...a].slice(0,10));
  }catch(e){setError(e.message)}
 }
 async function recallTicket(r){
  setBusy(r.id);
  try{
   const ticket=prepared.find(item=>item.id===r.id);
   const indexes=(ticket?._items||[]).filter(item=>r.station==="all"||item._station===r.station).map(item=>item._index);
   await recallKitchenItemsTransaction({db,store:STORE,orderId:r.id,indexes,actorUid:auth.currentUser?.uid||""});
   setRecall(a=>a.filter(x=>!(x.id===r.id&&x.station===r.station)));
  }catch(e){setError(e.message)}finally{setBusy("")}
 }
 async function toggle86(item){const id=item.productId||item.id;if(!catalog[id]){setError("No linked menu catalog record for this item.");return}try{await updateDoc(doc(db,"stores",STORE,"inventory",id),{outOfStock:true,outOfStockAt:serverTimestamp(),outOfStockBy:auth.currentUser?.uid||"",updatedAt:serverTimestamp(),updatedBy:auth.currentUser?.uid||""})}catch(e){setError(e.message)}}
 function testSound(){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;const c=new C(),o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(c.destination);o.frequency.value=740;g.gain.value=.035;o.start();o.stop(c.currentTime+.12);o.onended=()=>c.close()}catch(e){setError("Chime unavailable: "+e.message)}}
 const stationName=STATIONS.find(x=>x[0]===station)?.[1]||"All / Expo";
 return <main className={"kds-command "+(fullscreen?"is-fullscreen":"")}>
 <header className="kds-command-top"><div className="kds-command-title"><small>BURGR LABB / KITCHEN OPERATIONS</small><h1><ChefHat/> Kitchen Display</h1><span>Live production board · {stationName}</span></div>
 <div className="kds-top-metrics"><div><small>ACTIVE TICKETS</small><b>{prepared.length}</b></div><div><small>AVG TICKET</small><b>{avg}m</b></div><div className={late?"is-late":""}><small>OVER SLA</small><b>{late}</b></div><div><small>HOLD / STAGGER</small><b>{held.length}</b></div></div>
 <div className="kds-top-tools"><button onClick={()=>setShow86(v=>!v)}><ShieldAlert/>86 Manager</button><span><Printer/> Thermal / LAN: not connected</span><button onClick={()=>{setSound(v=>!v);if(!sound)testSound()}}>{sound?<Volume2/>:<VolumeX/>}</button><button onClick={()=>setDensity(v=>v===4?6:4)}>{density} cards</button><button onClick={()=>setFullscreen(v=>!v)}><Expand/></button><button onClick={()=>setLocked(v=>!v)}><LockKeyhole/>{locked?"Locked":"Lock"}</button></div></header>
 <div className="kds-station-bar"><nav>{STATIONS.map(([id,label,Icon])=><button key={id} className={station===id?"active":""} onClick={()=>setStation(id)}><Icon/><span>{label}</span><b>{id==="all"?prepared.length:stationCount(id)}</b></button>)}</nav><div className="kds-channel-tabs">{CHANNELS.map(c=><button key={c} className={channel===c?"active":""} onClick={()=>setChannel(c)}>{c}</button>)}</div><label className="kds-search"><Search/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Queue, table, guest or order"/></label></div>
 {error&&<div className="kds-error"><AlertTriangle/>{error}<button onClick={()=>setError("")}>Dismiss</button></div>}
 {show86&&<div className="kds-86-panel"><b>OUT-OF-STOCK MANAGER</b>{Object.values(catalog).filter(x=>x.outOfStock).map(x=><span key={x.id}>{x.name||x.productName} · 86</span>)}{!Object.values(catalog).some(x=>x.outOfStock)&&<span>No menu items currently marked 86.</span>}<button onClick={()=>setShow86(false)}><X/></button></div>}
 <section className="kds-board"><div className="kds-ticket-area"><div className="kds-board-heading"><div><small>LIVE PRODUCTION</small><h2>{stationName} tickets</h2></div><span>{ordered.length} matching tickets</span></div>
 <div className={"kds-ticket-grid density-"+density}>{ordered.length?ordered.map(t=>{const mins=age(t,now),rush=t.priority==="rush"||t.isReFire,allergy=t.allergyAlerts||t.allergies||t._items.some(i=>i.allergy||i.allergens),done=t._items.filter(i=>i._status==="done").length,allDone=t._items.length>0&&t._items.every(i=>i._status==="done");
 return <article key={t.id} className={"kds-command-ticket "+(mins>=12?"late ":mins>=7?"aging ":"")+(rush?"rush":"")}><header><div><strong>#{t.queueNumber||t.orderNumber||t.id.slice(-6)}</strong><span>{t.tableNumber?"TABLE "+t.tableNumber:(t.queueReference||channelOf(t))}</span></div><b><Clock3/>{mins}m</b></header>
 <div className="kds-ticket-tags">{rush&&<b className="rush-tag">RUSH / RE-FIRE</b>}{allergy&&<b className="allergy-tag"><AlertTriangle/> ALLERGY</b>}{t.hold&&<b className="hold-tag">HOLD</b>}</div><p className="kds-ticket-guest">{t.customerName||t.guestName||"Walk-in"} · {channelOf(t)} · {done}/{t._items.length} done</p>
 <div className="kds-lines">{t._items.map(i=><div key={i._index} className={"kds-line "+(i._status==="done"?"done":"")}><div className="kds-line-head"><b>{Number(i.quantity||1)}×</b><strong>{i.kitchenName||i.shortName||i.name||"Menu item"}</strong><small>{i._station}</small></div>
 {[...(i.modifiers||[]),...(i.addOns||[])].map((m,j)=>{const v=typeof m==="string"?m:m.name||m.label||m.option||"",remove=words(v).startsWith("no "),quantity=Number(m.quantity||1);return <span key={j} className={remove?"remove":"add"}>{remove?"− ":m.quantity?quantity+"× ":"+"}{v}</span>})}{(i.removals||[]).map((v,j)=><span key={"remove-"+j} className="remove">− No {v}</span>)}{i.doneness&&<span className="kds-line-spec">DONENESS · {i.doneness}</span>}{i.notes&&<p>{i.notes}</p>}{(i.hold||i.courseStatus==="hold")&&<span className="kds-line-hold"><Pause/> COURSE HOLD</span>}
 {station!=="all"&&<button className="kds-line-toggle" disabled={busy===t.id||i._status==="done"||i.hold||i.courseStatus==="hold"} onClick={()=>update(t,{},i._index,{kdsStatus:i._status==="cooking"?"done":"cooking",...(i._status==="cooking"?{stationBumpedAt:Timestamp.now()}:{stationStartedAt:Timestamp.now()})})}>{i._status==="done"?"DONE":i._status==="cooking"?"MARK DONE":"START PREP"}</button>}</div>)}</div>
 <footer><button onClick={()=>setSelected(t)}>Inspect</button><button onClick={()=>update(t,{priority:"rush",isReFire:true,rushAt:serverTimestamp()})}>Rush / Re-fire</button><button className="bump" disabled={busy===t.id||(station==="all"?!allDone:t._items.every(i=>i._status==="done"||i.hold||i.courseStatus==="hold"))} onClick={()=>station==="all"?update(t,{status:"ready",expoBumpedAt:serverTimestamp(),readyAt:serverTimestamp()}):bump(t)}>{station==="all"?(allDone?"RELEASE / READY":"WAITING FOR STATIONS"):"BUMP STATION"}</button></footer></article>})
 :<div className="kds-no-tickets"><ChefHat/><b>No active tickets</b><span>Live orders will appear here when fired to kitchen.</span></div>}</div></div>
 <aside className="kds-command-rail"><section><header><h3>ALL-DAY BATCH</h3><b>{batch.length}</b></header>{batch.length?batch.map(([n,q])=><div className="kds-batch-row" key={n}><span>{n}</span><b>{q}×</b></div>):<p>No active item demand.</p>}</section>
 <section><header><h3>HOLD / STAGGER</h3><b>{held.length}</b></header>{held.slice(0,8).map((i,j)=><div className="kds-rail-row" key={i.ticket.id+j}><b>{i.ticket.orderNumber||i.ticket.queueNumber||i.ticket.id.slice(-5)}</b><span>{i.name||"Held item"} · {i.fireAt?"Timed fire":"Course hold"}</span></div>)}{!held.length&&<p>No held items.</p>}</section>
 <section className="kds-allergy-watch"><header><h3>ALLERGY WATCH</h3><b>{allergies.length}</b></header>{allergies.map(t=><button key={t.id} onClick={()=>setSelected(t)}><AlertTriangle/>#{t.orderNumber||t.queueNumber||t.id.slice(-5)} · {t.customerName||"Guest"}</button>)}{!allergies.length&&<p>No active allergy flags.</p>}</section>
 <section><header><h3>PREP BUFFER</h3></header><div className="kds-buffer"><button onClick={()=>setPrepBuffer(v=>Math.max(0,v-1))}>−</button><b>+{prepBuffer} min</b><button onClick={()=>setPrepBuffer(v=>Math.min(15,v+1))}>+</button></div><small>Planning display only; does not change promised times.</small></section></aside></section>
 <footer className="kds-bottom-dock"><section><b><Undo2/> RECALL LAST 10</b>{recall.length?recall.map((r,i)=><button key={r.id+r.station+i} onClick={()=>recallTicket(r)} disabled={busy===r.id}>#{r.number} · {r.station.toUpperCase()} <RefreshCw/></button>):<span>Recently bumped tickets appear here.</span>}</section>
 <section><b>QUICK EXCEPTIONS</b><button onClick={()=>setSelected(prepared[0]||null)} disabled={!prepared.length}>Inspect / missing item</button><button onClick={()=>setError("Waste posting must be completed in Waste & Spoilage Log; no waste record was created.")}>Log burn / waste</button><button onClick={()=>setError("Runner / rider dispatch is not connected.")}>Request runner</button></section>
 <section><span><ChefHat/> {auth.currentUser?.email||"Kitchen session"}</span><span><RefreshCw/> Live Firestore feed</span><span><Printer/> Backup print unavailable</span><button onClick={()=>setMuted(v=>!v)}>{muted?<BellOff/>:<Bell/>}{muted?"Muted":"Alerts"}</button></section></footer>
 {selected&&<div className="kds-detail-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null)}}><section className="kds-detail"><header><div><small>ORDER / EXCEPTION DETAIL</small><h2>#{selected.orderNumber||selected.queueNumber||selected.id.slice(-6)}</h2></div><button onClick={()=>setSelected(null)}><X/></button></header>
 <div className="kds-detail-meta"><span>Order ID<b>{selected.id}</b></span><span>Channel<b>{channelOf(selected)}</b></span><span>Queue / Table<b>{selected.queueNumber||selected.tableNumber||selected.queueReference||"—"}</b></span><span>Guest<b>{selected.customerName||"Walk-in"}</b></span><span>Fired / Accepted<b>{selected.firedAt?.toDate?.().toLocaleString?.()||selected.acceptedAt?.toDate?.().toLocaleString?.()||"Not recorded"}</b></span></div>
 <h3>Line items</h3>{(selected.items||selected.ticketItems||[]).map((i,j)=><div className="kds-detail-line" key={j}><b>{i.quantity||1}× {i.name||"Menu item"}</b><span>{selected.kdsItemStates?.[String(j)]?.status||i.kdsStatus||i.status||"queued"}</span><small>{i.notes||"No kitchen note"}</small></div>)}
 <div className="kds-detail-actions"><button onClick={()=>update(selected,{priority:"rush",isReFire:true,rushAt:serverTimestamp()})}><Flame/> Send re-fire priority</button><button onClick={()=>setError("Backup chit printing is not connected to a configured printer.")}><Printer/> Print backup chit</button></div>
 <p>Waste, allergy acknowledgement, and PIN approval remain in their existing controlled workflows. No substitute records are created here.</p></section></div>}
 {locked&&<div className="kds-lock-overlay"><LockKeyhole/><b>Kitchen screen locked</b><span>PIN verification is not connected in this release.</span><button onClick={()=>setLocked(false)}>Return to board</button></div>}
 </main>;
}