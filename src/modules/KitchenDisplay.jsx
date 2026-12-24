import React,{useEffect,useMemo,useState} from "react";
import {auth,db} from "../firebase";
import {collection,doc,onSnapshot,runTransaction,serverTimestamp,updateDoc,Timestamp} from "firebase/firestore";
import {Flame,Utensils,GlassWater,PackageCheck,AlertTriangle,Undo2,Clock3,Volume2,VolumeX,Play,Pause,CheckCircle2,ChefHat} from "lucide-react";
import "./kds-display.css";

const STORE="burgr-labb";
const STATIONS=[["grill","Grill",Flame],["fryer","Fryer & Sides",Utensils],["drinks","Drinks & Shakes",GlassWater],["expo","Assembly / Expo",PackageCheck]];
const ms=v=>v?.toMillis?.()||0;
const words=v=>String(v||"").toLowerCase();
function inferStation(product={}){
 const explicit=words(product.kdsStation||product.station||product.stationRouting||product.prepStation);
 if(explicit.includes("drink")||explicit.includes("bar"))return "drinks";
 if(explicit.includes("fry")||explicit.includes("side"))return "fryer";
 if(explicit.includes("grill")||explicit.includes("protein"))return "grill";
 const category=words(product.category||product.categoryName),name=words(product.name||product.productName);
 if(/drink|shake|soda|tea|coffee|juice|beverage/.test(category+" "+name))return "drinks";
 if(/side|fries|fry|ring|nugget|tender/.test(category+" "+name))return "fryer";
 if(/burger|patty|bacon|bun|chicken|beef|steak|grill/.test(category+" "+name))return "grill";
 return "grill";
}
function itemStation(item,catalog){return item.kdsStation||catalog[item.id]?.kdsStation||inferStation(catalog[item.id]||item);}
function age(ticket,now){const start=ms(ticket.firedAt||ticket.createdAt);return start?Math.max(0,Math.floor((now-start)/60000)):0;}
function statusColor(m){return m>10?"late":m>=6?"warning":"ontime";}

export default function KitchenDisplay(){
 const [tickets,setTickets]=useState([]),[catalog,setCatalog]=useState({}),[station,setStation]=useState("grill");
 const [now,setNow]=useState(Date.now()),[dark,setDark]=useState(true),[sound,setSound]=useState(true);
 const [busy,setBusy]=useState(""),[error,setError]=useState(""),[recall,setRecall]=useState([]),[ack,setAck]=useState({});
 const [rushReason,setRushReason]=useState({});
 useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(t)},[]);
 useEffect(()=>{
  const stop1=onSnapshot(collection(db,"stores",STORE,"kitchen"),s=>setTickets(s.docs.map(d=>({id:d.id,...d.data()})).filter(t=>!["completed","cancelled"].includes(t.status))),e=>setError("Kitchen tickets: "+e.message));
  const stop2=onSnapshot(collection(db,"stores",STORE,"inventory"),s=>{const map={};s.docs.forEach(d=>{const x=d.data();if(x.isMenuItem===true)map[d.id]={...x,id:d.id,kdsStation:x.kdsStation||x.station||x.prepStation||null};});setCatalog(map)},e=>setError("Menu routing: "+e.message));
  return()=>{stop1();stop2()};
 },[]);
 const open=tickets.filter(t=>!["completed","cancelled"].includes(t.status));
 const routed=useMemo(()=>open.map(t=>({...t,items:(t.items||[]).map((it,i)=>({...it,_key:String(i),_station:itemStation(it,catalog),_status:it.kdsStatus||"queued"}))})),[open,catalog]);
 const visible=station==="expo"?routed:routed.map(t=>({...t,items:t.items.filter(i=>i._station===station)})).filter(t=>t.items.length);
 const allDay=useMemo(()=>{const totals={};routed.forEach(t=>t.items.forEach(i=>{if(i._station===station){const n=i.name||"Menu item";totals[n]=(totals[n]||0)+Number(i.quantity||1)}}));return Object.entries(totals).sort((a,b)=>b[1]-a[1])},[routed,station]);
 const counts=useMemo(()=>STATIONS.slice(0,3).map(([id,label])=>({id,label,count:routed.reduce((n,t)=>n+t.items.filter(i=>i._station===id&&i._status!=="done").length,0)})),[routed]);

 async function changeItem(ticket,itemIndex,patch){
  const key=ticket.id+":"+itemIndex;setBusy(key);setError("");
  try{
   const kitchenRef=doc(db,"stores",STORE,"kitchen",ticket.id);
   const salesRef=doc(db,"stores",STORE,"sales",ticket.id);
   await runTransaction(db,async tx=>{
    const [ks,ss]=await Promise.all([tx.get(kitchenRef),tx.get(salesRef)]);if(!ks.exists())throw new Error("Kitchen ticket no longer exists.");
    const data=ks.data(),items=[...(data.items||[])];
    if(!items[itemIndex])throw new Error("Ticket item no longer exists.");
    items[itemIndex]={...items[itemIndex],...patch};
    const allDone=items.every((it,idx)=>(it.kdsStatus||"queued")==="done" || idx===itemIndex&&patch.kdsStatus==="done");
    tx.update(kitchenRef,{items,updatedAt:serverTimestamp(),...(allDone?{allStationsBumpedAt:serverTimestamp()}: {})});
    if(ss.exists())tx.update(salesRef,{items,updatedAt:serverTimestamp()});
   });
  }catch(e){setError(e.message)}finally{setBusy("")}
 }
 async function bumpStation(ticket){
  const items=ticket.items||[];const indices=items.map((it,i)=>({it,i})).filter(x=>itemStation(x.it,catalog)===station&&x.it.kdsStatus!=="done");
  for(const x of indices) await changeItem(ticket,x.i,{kdsStatus:"done",stationBumpedAt:Timestamp.now(),stationBumpedBy:auth.currentUser?.uid||""});
  setRecall(r=>[{id:ticket.id,number:ticket.orderNumber||ticket.id.slice(-6),station,at:Date.now()},...r].slice(0,10));
 }
 async function expoRelease(ticket){
  if(ticket.items?.some(it=>(it.kdsStatus||"queued")!=="done"))return;
  setBusy(ticket.id);setError("");
  try{
   const salesRef=doc(db,"stores",STORE,"sales",ticket.id),kitchenRef=doc(db,"stores",STORE,"kitchen",ticket.id);
   await runTransaction(db,async tx=>{
    const [ks,ss]=await Promise.all([tx.get(kitchenRef),tx.get(salesRef)]);
    if(!ks.exists())throw new Error("Ticket no longer exists.");
    if((ks.data().items||[]).some(it=>(it.kdsStatus||"queued")!=="done"))throw new Error("One or more stations have not bumped their items.");
    const payload={status:"ready",readyAt:serverTimestamp(),expoBumpedAt:serverTimestamp(),updatedAt:serverTimestamp()};
    tx.update(kitchenRef,payload);if(ss.exists())tx.update(salesRef,payload);
   });
   setRecall(r=>[{id:ticket.id,number:ticket.orderNumber||ticket.id.slice(-6),station:"expo",at:Date.now()},...r].slice(0,10));
  }catch(e){setError(e.message)}finally{setBusy("")}
 }
 async function recallTicket(entry){
  setBusy(entry.id);try{
   const k=doc(db,"stores",STORE,"kitchen",entry.id),s=doc(db,"stores",STORE,"sales",entry.id);
   await runTransaction(db,async tx=>{
    const [ks,ss]=await Promise.all([tx.get(k),tx.get(s)]);
    if(!ks.exists())throw new Error("Ticket cannot be recalled.");
    const data=ks.data(),items=(data.items||[]).map(it=>entry.station==="expo"?{...it,kdsStatus:"queued",stationBumpedAt:null}:{...it,...(itemStation(it,catalog)===entry.station?{kdsStatus:"queued",stationBumpedAt:null}:{})});
    tx.update(k,{items,status:"preparing",updatedAt:serverTimestamp()});if(ss.exists())tx.update(s,{items,status:"preparing",updatedAt:serverTimestamp()});
   });
   setRecall(r=>r.filter(x=>!(x.id===entry.id&&x.station===entry.station)));
  }catch(e){setError(e.message)}finally{setBusy("")}
 }
 async function toggle86(item){
  if(!item.id)return setError("Cannot 86 an item without its menu catalog link.");
  try{await updateDoc(doc(db,"stores",STORE,"inventory",item.id),{outOfStock:true,outOfStockAt:serverTimestamp(),outOfStockBy:auth.currentUser?.uid||""});}
  catch(e){setError("Could not update menu availability: "+e.message)}
 }
 async function setRush(ticket){
  const reason=rushReason[ticket.id]||"Wrong Build";
  try{await updateDoc(doc(db,"stores",STORE,"kitchen",ticket.id),{priority:"rush",rushReason:reason,rushAt:serverTimestamp(),updatedAt:serverTimestamp()});}
  catch(e){setError(e.message)}
 }
 async function acknowledge(ticket){try{await updateDoc(doc(db,"stores",STORE,"kitchen",ticket.id),{allergyAcknowledgedAt:serverTimestamp(),allergyAcknowledgedBy:auth.currentUser?.uid||""});setAck(a=>({...a,[ticket.id]:true}));}catch(e){setError("Could not record allergy acknowledgement: "+e.message)}}
 const ordered=[...visible].sort((a,b)=>(a.priority==="rush"?-1:0)-(b.priority==="rush"?-1:0)||ms(a.createdAt)-ms(b.createdAt));
 const tone=()=>{try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;const c=new C(),o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(c.destination);o.frequency.value=station==="expo"?880:660;g.gain.value=.045;o.start();o.stop(c.currentTime+.13);o.onended=()=>c.close()}catch{}};
 useEffect(()=>{if(sound&&tickets.length)tone()},[tickets.length]);
 return <main className={"kds-shell "+(dark?"kds-dark":"kds-light")}>
  <header className="kds-top"><div><small>BURGR LABB · KITCHEN OPERATIONS</small><h1><ChefHat/> Kitchen Display System</h1><p>{open.length} active tickets · live Firestore sync</p></div><div className="kds-controls"><button onClick={()=>setDark(!dark)}>{dark?"Light":"Dark"} mode</button><button onClick={()=>setSound(!sound)}>{sound?<Volume2/>:<VolumeX/>} Sound</button></div></header>
  {error&&<div className="kds-error"><AlertTriangle/> {error}</div>}
  <nav className="kds-stations">{STATIONS.map(([id,label,Icon])=><button key={id} className={station===id?"active":""} onClick={()=>setStation(id)}><Icon/><span>{label}</span><b>{id==="expo"?open.length:counts.find(x=>x.id===id)?.count||0}</b></button>)}</nav>
  <div className="kds-layout">
   {station!=="expo"&&<aside className="kds-allday"><h2>ALL-DAY COUNT</h2>{allDay.length?allDay.map(([name,qty])=><div key={name}><span>{name}</span><b>{qty}×</b></div>):<p>No active items</p>}<hr/><h3>Station load</h3>{counts.map(x=><div key={x.id}><span>{x.label}</span><b>{x.count}</b></div>)}</aside>}
   <section className="kds-tickets">{ordered.length?ordered.map(t=>{
    const mins=age(t,now),allergy=t.allergyAlerts||t.allergies||t.items?.some(i=>i.allergens);
    const stationItems=station==="expo"?t.items:t.items;
    const done=stationItems.filter(i=>i._status==="done").length;
    const allDone=t.items.length>0&&t.items.every(i=>i._status==="done");
    return <article key={t.id} className={"kds-ticket "+statusColor(mins)+(t.priority==="rush"?" rush":"")}>
     <header><div><strong>{t.orderNumber||t.id.slice(-6)}</strong><span className="kds-channel">{t.serviceType||"DINE-IN"}{t.tableNumber?" · "+t.tableNumber:""}</span></div><div className="kds-age"><Clock3/>{mins}m</div></header>
     {allergy&&<div className="kds-allergy"><AlertTriangle/> ALLERGY ALERT · {Array.isArray(allergy)?allergy.join(", "):String(allergy===true?"Check item allergy notes":allergy)} — VERIFY SEPARATE UTENSILS {(t.allergyAcknowledgedAt||ack[t.id])?"✓ ACKNOWLEDGED":<button onClick={()=>acknowledge(t)}>ACKNOWLEDGE</button>}</div>}
     {t.priority==="rush"&&<div className="kds-rush">RUSH / RE-FIRE · {t.rushReason||"Priority"}</div>}
     <div className="kds-ticket-meta">{t.customerName||"Guest"} · {t.serviceType||"POS"} · {done}/{t.items.length} items done</div>
     {stationItems.map((it)=>{
      const index=Number(it._key),isHold=it.hold===true||it.courseStatus==="hold";
      return <div className={"kds-item "+(it._status==="done"?"is-done":"")} key={it._key}>
       <div className="kds-item-main"><b>{it.quantity}×</b><strong>{it.name}</strong><span className="kds-route">{STATIONS.find(s=>s[0]===it._station)?.[1]||it._station}</span></div>
       {(it.modifiers||[]).map((m,i)=><span className={words(m).startsWith("no ")?"kds-remove":"kds-add"} key={i}>{String(m).startsWith("NO ")?"− ":"+ "}{String(m)}</span>)}
       {it.doneness&&<b className="kds-spec">DONENESS: {it.doneness}</b>}{it.cheese&&<b className="kds-spec">CHEESE: {it.cheese}</b>}
       {it.notes&&<div className="kds-notes">{it.notes}</div>}
       {isHold&&<span className="kds-hold"><Pause/> HOLD COURSE</span>}
       {station!=="expo"&&<div className="kds-item-actions"><button disabled={busy===t.id+":"+index||it._status==="done"||isHold} onClick={()=>changeItem(t,index,it._status==="cooking"?{kdsStatus:"done",stationBumpedAt:Timestamp.now(),stationBumpedBy:auth.currentUser?.uid||""}:{kdsStatus:"cooking",startedAt:Timestamp.now(),startedBy:auth.currentUser?.uid||""})}>{it._status==="done"?"DONE":it._status==="cooking"?"MARK DONE":"START COOKING"}</button><button className="kds-86" onClick={()=>toggle86(it)}>86 ITEM</button></div>}
      </div>
     })}
     {station!=="expo"?<button className="kds-ticket-bump" disabled={busy===t.id||stationItems.every(i=>i._status==="done")} onClick={()=>bumpStation(t)}>BUMP ENTIRE {station.toUpperCase()} TICKET</button>:<div className="kds-expo"><div>{t.items.map(i=><span key={i._key} className={i._status==="done"?"done":""}>{i._status==="done"?"✓":"○"} {i._station}</span>)}</div><button disabled={!allDone||busy===t.id||!!allergy&&!(t.allergyAcknowledgedAt||ack[t.id])} onClick={()=>expoRelease(t)}>{allDone?"READY TO SERVE":"WAITING FOR ALL STATIONS"}</button></div>}
     <div className="kds-ticket-foot"><select value={rushReason[t.id]||"Wrong Build"} onChange={e=>setRushReason(r=>({...r,[t.id]:e.target.value}))}><option>Wrong Build</option><option>Burned</option><option>Dropped</option></select><button onClick={()=>setRush(t)}>RUSH / RE-FIRE</button></div>
    </article>
   }):<div className="kds-empty">No active tickets for this station.</div>}</section>
   <aside className="kds-recall"><h2><Undo2/> RECALL LAST 10</h2>{recall.length?recall.map((r,i)=><div key={r.id+r.station+i}><span>#{r.number} · {r.station.toUpperCase()}</span><button disabled={busy===r.id} onClick={()=>recallTicket(r)}>Recall</button></div>):<p>Recently bumped tickets appear here.</p>}</aside>
  </div>
 </main>;
}
