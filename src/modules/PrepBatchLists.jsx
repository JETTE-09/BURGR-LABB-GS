import React,{useEffect,useMemo,useState} from "react";
import {auth,db} from "../firebase";
import {addDoc,collection,doc,onSnapshot,runTransaction,serverTimestamp,Timestamp} from "firebase/firestore";
import {ChefHat,ClipboardList,Clock3,PackageCheck,Printer,Plus,RefreshCw,AlertTriangle,CheckCircle2,CalendarDays,Trash2} from "lucide-react";
import "./prep-batch.css";

const STORE="burgr-labb",ROOT=["stores",STORE];
const DAYS=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const STATIONS=["Butcher / Meat","Cold Prep / Produce","Sauces & Condiments","Fry & Side Prep","Other"];
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const dateKey=d=>{const x=d instanceof Date?d:d?.toDate?.();return x?x.toLocaleDateString("en-CA"):""};
const stamp=v=>v?.toDate?.()||null;
const when=v=>stamp(v)?.toLocaleString("en-PH",{dateStyle:"short",timeStyle:"short"})||"—";
const qty=n=>Number(n||0).toLocaleString("en-PH",{maximumFractionDigits:3});
const expiryState=(expires,now)=>{const ms=stamp(expires)?.getTime();if(!ms)return "unknown";return ms<=now?"expired":ms-now<=15*60000?"amber":"safe"};
function dayPar(item,day){return Number(item.parByDay?.[DAYS[day]]??item.dailyPar??0)}
function weekdayOf(date){return new Date(date+"T12:00:00").getDay()}
function salesCount(sales,item,day){const ids=new Set(item.demandProductIds||[]);if(!ids.size)return 0;const cutoff=Date.now()-28*86400000;const matching=sales.filter(s=>s.status==="completed"&&s.createdAt?.toDate&&s.createdAt.toDate().getTime()>=cutoff&&s.createdAt.toDate().getDay()===day);const total=matching.reduce((sum,s)=>sum+(s.items||[]).reduce((n,line)=>n+(ids.has(line.productId||line.id)?Number(line.quantity||0):0),0),0);return total/4}
export default function PrepBatchLists(){
 const [inventory,setInventory]=useState([]),[sales,setSales]=useState([]),[reservations,setReservations]=useState([]),[tasks,setTasks]=useState([]),[batches,setBatches]=useState([]),[members,setMembers]=useState([]);
 const [tab,setTab]=useState("production"),[now,setNow]=useState(Date.now()),[busy,setBusy]=useState(""),[error,setError]=useState(""),[message,setMessage]=useState(""),[reservationAccessError,setReservationAccessError]=useState("");
 const [selected,setSelected]=useState(""),[multiplier,setMultiplier]=useState("1"),[customMultiplier,setCustomMultiplier]=useState(""),[actual,setActual]=useState("");
 const [taskActual,setTaskActual]=useState({}),[taskEmployee,setTaskEmployee]=useState({}),[taskStart,setTaskStart]=useState({});
 const [holdItem,setHoldItem]=useState(""),[holdMinutes,setHoldMinutes]=useState("20"),[holdLabel,setHoldLabel]=useState("");
 const [form,setForm]=useState({name:"",unit:"pcs",station:STATIONS[0],batchYield:"1",shelfLifeHours:"",holdMinutes:"",bufferQty:"",reservationUnitsPerGuest:"0",demandProductIds:"",parByDay:Object.fromEntries(DAYS.map(d=>[d,"0"])),pullQty:""});
 const [recipe,setRecipe]=useState([{ingredientId:"",quantity:""}]);
 const today=dateKey(new Date()),day=weekdayOf(today),actor=auth.currentUser?.uid||"";
 useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(t)},[]);
 useEffect(()=>{const stops=[
 onSnapshot(collection(db,...ROOT,"inventory"),s=>setInventory(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Inventory: "+e.message)),
 onSnapshot(collection(db,...ROOT,"sales"),s=>setSales(s.docs.map(d=>({id:d.id,...d.data()})).slice(-1000)),e=>setError("Sales: "+e.message)),
 onSnapshot(collection(db,...ROOT,"guests","reservations","records"),s=>{setReservations(s.docs.map(d=>({id:d.id,...d.data()})));setReservationAccessError("");},e=>{setReservations([]);setReservationAccessError(e.code==="permission-denied"?"Your role needs Guest Experience → Reservations read access to include booking quantities. The rest of Prep & Batch Lists remains available.":e.message);}),
 onSnapshot(collection(db,...ROOT,"prepTasks"),s=>setTasks(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError("Prep tasks: "+e.message)),
 onSnapshot(collection(db,...ROOT,"prepBatches"),s=>setBatches(s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0))),e=>setError("Prep batches: "+e.message)),
 onSnapshot(collection(db,...ROOT,"members"),s=>setMembers(s.docs.map(d=>({id:d.id,...d.data()})).filter(m=>m.active!==false)),()=>setMembers([]))
 ];return()=>stops.forEach(x=>x())},[]);
 const raw=inventory.filter(x=>x.recordType==="raw_material"&&x.active!==false);
 const recipes=inventory.filter(x=>x.recordType==="sub_recipe"&&x.active!==false);
 const staff=members;
 const reservationsToday=reservations.filter(r=>r.date===today&&["booked","arrived","seated"].includes(r.status||"booked"));
 const production=recipes.map(item=>{
  const configuredPar=dayPar(item,day),salesVelocity=salesCount(sales,item,day),par=Math.max(configuredPar,Math.ceil(salesVelocity)),carry=Math.max(0,Number(item.stockOnHand||0)),reserved=reservationsToday.reduce((n,r)=>n+Math.max(0,Number(r.partySize||0))*Number(item.reservationUnitsPerGuest||0),0);
  const target=Math.max(0,Math.ceil(par+reserved));
  return {...item,par,configuredPar,carry,reserved,salesVelocity,toPrep:Math.max(0,target-carry),buffer:Number(item.bufferQty||0)};
 });
 const holds=tasks.filter(t=>t.status==="hold"&&t.holdExpiresAt);
 const activeBatches=batches.filter(b=>b.status==="completed"&&stamp(b.expiresAt)?.getTime()>now);
 const selectedItem=recipes.find(x=>x.id===selected);
 const factor=multiplier==="custom"?Number(customMultiplier):Number(multiplier);
 const expected=selectedItem?Number(selectedItem.batchYield||1)*factor:0;
 const actualYield=Number(actual);
 const overdue=activeBatches.filter(b=>expiryState(b.expiresAt,now)==="amber"||expiryState(b.expiresAt,now)==="expired");
 const low=production.filter(x=>x.stockOnHand<=x.buffer&&x.buffer>0);
 const setErr=e=>setError(e?.message||String(e));
 function updatePar(dayName,value){setForm(f=>({...f,parByDay:{...f.parByDay,[dayName]:value}}))}
 function addRecipeLine(){setRecipe(r=>[...r,{ingredientId:"",quantity:""}])}
 async function createSubRecipe(e){
  e.preventDefault();setError("");setMessage("");
  const name=form.name.trim(),yieldQty=Number(form.batchYield);
  const lines=recipe.map(x=>({ingredientId:x.ingredientId,quantity:Number(x.quantity)}));
  if(!name||!form.unit.trim()||!lines.length||lines.some(x=>!x.ingredientId||!Number.isFinite(x.quantity)||x.quantity<=0))return setError("Complete the sub-recipe name, unit and ingredient quantities.");
  if(new Set(lines.map(x=>x.ingredientId)).size!==lines.length)return setError("Each ingredient can appear only once.");
  if(!Number.isFinite(yieldQty)||yieldQty<=0)return setError("Enter the expected output quantity for one batch.");
  if(!Number.isFinite(Number(form.shelfLifeHours))||Number(form.shelfLifeHours)<=0)return setError("Enter a shelf life in hours.");
  setBusy("configure");
  try{
   const ref=doc(collection(db,...ROOT,"inventory"));
   const verified=lines.map(x=>({...x,ingredientName:raw.find(i=>i.id===x.ingredientId)?.name||"",unit:raw.find(i=>i.id===x.ingredientId)?.unit||""}));
   await runTransaction(db,async tx=>{
    const snaps=await Promise.all(lines.map(x=>tx.get(doc(db,...ROOT,"inventory",x.ingredientId))));
    snaps.forEach((s,i)=>{if(!s.exists()||s.data().recordType!=="raw_material")throw new Error("A recipe ingredient is no longer an active raw material.");});
    tx.set(ref,{name,recordType:"sub_recipe",category:"Prep / Sub-recipe",unit:form.unit.trim(),stockOnHand:0,active:true,recipe:verified,batchYield:yieldQty,station:form.station,demandProductIds:form.demandProductIds.split(",").map(x=>x.trim()).filter(Boolean),shelfLifeHours:Number(form.shelfLifeHours),holdMinutes:form.holdMinutes===""?null:Number(form.holdMinutes),bufferQty:Math.max(0,Number(form.bufferQty)||0),reservationUnitsPerGuest:Math.max(0,Number(form.reservationUnitsPerGuest)||0),parByDay:Object.fromEntries(DAYS.map(d=>[d,Math.max(0,Number(form.parByDay[d])||0)])),pullQty:Math.max(0,Number(form.pullQty)||0),createdAt:serverTimestamp(),createdBy:actor,updatedAt:serverTimestamp(),updatedBy:actor});
   });
   setForm({name:"",unit:"pcs",station:STATIONS[0],batchYield:"1",shelfLifeHours:"48",holdMinutes:"",bufferQty:"",reservationUnitsPerGuest:"0",demandProductIds:"",parByDay:Object.fromEntries(DAYS.map(d=>[d,"0"])),pullQty:""});setRecipe([{ingredientId:"",quantity:""}]);setMessage("Sub-recipe and day-of-week par settings saved.");
  }catch(e){setErr(e)}finally{setBusy("")}
 }
 async function createTask(item){
  setBusy(item.id);setError("");
  try{await addDoc(collection(db,...ROOT,"prepTasks"),{itemId:item.id,name:item.name,station:item.station||"Other",plannedQuantity:item.toPrep,completedQuantity:0,status:"pending",businessDate:today,assignedEmployeeId:actor,createdBy:actor,createdAt:serverTimestamp()});setMessage("Prep task added to today's production sheet.");}
  catch(e){setErr(e)}finally{setBusy("")}
 }
 async function taskAction(task,done){
  const employee=taskEmployee[task.id]||actor,amount=Number(taskActual[task.id]??task.plannedQuantity??0);
  if(done&&(!Number.isFinite(amount)||amount<0))return setError("Enter a valid actual prepped quantity.");
  setBusy(task.id);setError("");
  try{await runTransaction(db,async tx=>{const ref=doc(db,...ROOT,"prepTasks",task.id),snap=await tx.get(ref);if(!snap.exists())throw new Error("Prep task no longer exists.");tx.update(ref,{status:done?"completed":"in_progress",completedQuantity:done?amount:Number(snap.data().completedQuantity||0),actualPreppedQty:done?amount:null,assignedEmployeeId:employee,preppedBy:done?employee:null,startedAt:done?(snap.data().startedAt||Timestamp.now()):Timestamp.now(),completedAt:done?serverTimestamp():null,updatedAt:serverTimestamp()});});}
  catch(e){setErr(e)}finally{setBusy("")}
 }
 async function completeBatch(){
  if(!selectedItem)return setError("Choose a configured sub-recipe.");
  if(!Number.isFinite(factor)||factor<=0||!Number.isFinite(actualYield)||actualYield<=0)return setError("Enter a valid batch scale and actual yield.");
  const recipeLines=selectedItem.recipe||[];
  if(!recipeLines.length)return setError("This sub-recipe has no saved raw-ingredient recipe.");
  setBusy("batch");setError("");setMessage("");
  const batchRef=doc(collection(db,...ROOT,"prepBatches")),actorUid=actor,preppedAt=Timestamp.now();
  try{
   await runTransaction(db,async tx=>{
    const outputRef=doc(db,...ROOT,"inventory",selectedItem.id);
    const outputSnap=await tx.get(outputRef);
    if(!outputSnap.exists()||outputSnap.data().recordType!=="sub_recipe")throw new Error("Sub-recipe configuration changed.");
    const refs=recipeLines.map(line=>doc(db,...ROOT,"inventory",line.ingredientId));
    const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
    const deductions=recipeLines.map((line,i)=>{const data=snaps[i].data();const amount=Number(line.quantity)*factor; if(!snaps[i].exists()||data.recordType!=="raw_material")throw new Error("A raw ingredient is missing.");if(!Number.isFinite(amount)||amount<=0||Number(data.stockOnHand)<amount)throw new Error("Insufficient stock for "+(data.name||line.ingredientName)+".");return {id:line.ingredientId,ref:refs[i],name:data.name||line.ingredientName,unit:data.unit||line.unit||"",before:Number(data.stockOnHand),amount,cost:(data.averageCost??data.weightedAverageCost??data.costPrice)==null?null:Number(data.averageCost??data.weightedAverageCost??data.costPrice)}}); 
    const out=outputSnap.data(),before=Number(out.stockOnHand||0),costComplete=deductions.every(d=>d.cost!==null),inputCost=costComplete?deductions.reduce((n,d)=>n+d.amount*d.cost,0):null,varianceCost=costComplete?Math.max(0,expected-actualYield)*(expected>0?inputCost/expected:0):null,oldCost=Number(out.averageCost??out.weightedAverageCost??out.costPrice??0),newUnitCost=costComplete?(before*oldCost+inputCost)/(before+actualYield):null,expiresAt=Timestamp.fromMillis(preppedAt.toMillis()+Number(out.shelfLifeHours||24)*3600000),batchId=batchRef.id;
    deductions.forEach(d=>{const movement=doc(collection(db,...ROOT,"inventory",d.id,"movements"));tx.update(d.ref,{stockOnHand:d.before-d.amount,updatedAt:serverTimestamp(),updatedBy:actorUid});tx.set(movement,{type:"OUT - PREP",movementCode:"prep_consumption",quantityBefore:d.before,quantityChange:-d.amount,quantityAfter:d.before-d.amount,unit:d.unit,reason:"Prep batch "+batchId,batchId,subRecipeId:selectedItem.id,actorUid,createdAt:serverTimestamp()});});
    const outputMovement=doc(collection(db,...ROOT,"inventory",selectedItem.id,"movements"));
    tx.update(outputRef,{stockOnHand:before+actualYield,...(costComplete?{averageCost:newUnitCost,weightedAverageCost:newUnitCost,costPrice:newUnitCost}:{}),updatedAt:serverTimestamp(),updatedBy:actorUid,lastBatchId:batchId});
    tx.set(outputMovement,{type:"IN - SUB-RECIPE",movementCode:"prep_output",quantityBefore:before,quantityChange:actualYield,quantityAfter:before+actualYield,unit:out.unit||"",reason:"Completed prep batch "+batchId,batchId,subRecipeId:selectedItem.id,actorUid,createdAt:serverTimestamp()});
    tx.set(batchRef,{batchId,remainingQty:actualYield,varianceCost,subRecipeId:selectedItem.id,subRecipeName:out.name,outputProductId:selectedItem.id,outputProductName:out.name,outputUnit:out.unit||"",station:out.station||"Other",scaleFactor:factor,plannedYield:expected,actualYield,variance:actualYield-expected,varianceQty:expected-actualYield,rawIngredientsDeducted:deductions.map(d=>({ingredientId:d.id,ingredientName:d.name,quantity:d.amount,unit:d.unit,unitCost:d.cost})),inputDeductions:deductions.map(d=>({ingredientId:d.id,ingredientName:d.name,quantity:d.amount,unit:d.unit})),status:"completed",preppedAt,expiresAt,createdAt:serverTimestamp(),createdBy:actorUid,preppedBy:actorUid,employeeInitials:(staff.find(m=>m.id===actorUid)?.name||"").split(/\s+/).map(x=>x[0]).join("").slice(0,3).toUpperCase(),holdMinutes:out.holdMinutes||null});
    tx.set(doc(db,...ROOT,"auditLogs",batchId),{action:"prep_batch_completed",entityType:"prep_batch",entityId:batchId,batch_id:batchId,sub_recipe_id:selectedItem.id,prepped_by:actorUid,raw_ingredients_deducted:deductions.map(d=>({ingredientId:d.id,quantity:d.amount,unit:d.unit})),actual_yield:actualYield,created_at:serverTimestamp(),expires_at:expiresAt,actorUid,createdAt:serverTimestamp()});
   });
   setMessage("Batch completed. Raw OUT, sub-recipe IN, yield variance, expiry and audit records were posted atomically.");setActual("");setMultiplier("1");setCustomMultiplier("");
  }catch(e){setErr(e)}finally{setBusy("")}
 }
 async function discardExpired(batch){
  if(expiryState(batch.expiresAt,now)!=="expired")return setError("This batch has not reached its configured expiry time.");
  setBusy(batch.id);setError("");
  try{await runTransaction(db,async tx=>{
   const batchRef=doc(db,...ROOT,"prepBatches",batch.id),itemRef=doc(db,...ROOT,"inventory",batch.subRecipeId),wasteRef=doc(db,...ROOT,"inventory","waste","records",batch.id);
   const [bs,is,ws]=await Promise.all([tx.get(batchRef),tx.get(itemRef),tx.get(wasteRef)]);
   if(!bs.exists()||bs.data().status!=="completed")throw new Error("Batch is no longer active.");
   if(ws.exists())throw new Error("Waste has already been posted for this batch.");
   const data=bs.data(),item=is.data(),remaining=Number(data.remainingQty??data.actualYield??0);
   if(!is.exists()||!Number.isFinite(remaining)||remaining<=0)throw new Error("No remaining batch quantity is available to discard.");
   const before=Number(item.stockOnHand||0);if(before<remaining)throw new Error("Sub-recipe stock is lower than the batch balance; reconcile before discarding.");
   const movement=doc(collection(db,...ROOT,"inventory",data.subRecipeId,"movements"));
   tx.update(itemRef,{stockOnHand:before-remaining,updatedAt:serverTimestamp(),updatedBy:actor});
   tx.update(batchRef,{status:"discarded",remainingQty:0,discardedAt:serverTimestamp(),discardedBy:actor,discardReason:"Expired / Past Shelf-Life"});
   tx.set(movement,{type:"OUT - WASTE",movementCode:"expired_prep_waste",quantityBefore:before,quantityChange:-remaining,quantityAfter:before-remaining,unit:item.unit||"",reason:"Expired / Past Shelf-Life",batchId:batch.id,actorUid:actor,createdAt:serverTimestamp()});
   tx.set(wasteRef,{status:"posted",mode:"raw",itemId:data.subRecipeId,itemName:data.subRecipeName,quantity:remaining,unit:item.unit||"",reasonCode:"expired_shelf_life",reasonLabel:"Expired / Past Shelf-Life",financialBucket:"Spoilage & expiry",expenseAccount:"cogs_waste",batchId:batch.id,estimatedCost:remaining*Number(item.averageCost??item.weightedAverageCost??item.costPrice??0),createdBy:actor,actorUid:actor,createdAt:serverTimestamp()});
   tx.set(doc(db,...ROOT,"auditLogs","waste_"+batch.id),{action:"prep_batch_expired_discarded",entityType:"prep_batch",entityId:batch.id,batch_id:batch.id,actorUid:actor,createdAt:serverTimestamp()});
  });setMessage("Expired batch discarded and posted to Waste & Spoilage Log.");}
  catch(e){setErr(e)}finally{setBusy("")}
 }
 async function clearHold(task){setBusy(task.id);try{await runTransaction(db,async tx=>{const ref=doc(db,...ROOT,"prepTasks",task.id),snap=await tx.get(ref);if(!snap.exists()||snap.data().status!=="hold")throw new Error("Hold timer is already cleared.");tx.update(ref,{status:"completed",holdClearedAt:serverTimestamp(),holdClearedBy:actor,updatedAt:serverTimestamp()});});}catch(e){setErr(e)}finally{setBusy("")}}
 async function startHold(item){
  const mins=Number(holdMinutes);if(!item||!Number.isFinite(mins)||mins<=0)return setError("Select an item and a valid hold duration.");
  setBusy("hold");
  try{const start=Timestamp.now();await addDoc(collection(db,...ROOT,"prepTasks"),{name:holdLabel.trim()||item.name+" line hold",itemId:item.id,station:item.station||"Line",status:"hold",holdStartedAt:start,holdExpiresAt:Timestamp.fromMillis(start.toMillis()+mins*60000),holdMinutes:mins,createdBy:actor,createdAt:serverTimestamp()});setMessage("Hold timer started.");}
  catch(e){setErr(e)}finally{setBusy("")}
 }
 function printLabel(batch){
  const win=window.open("","_blank","width=360,height=260");if(!win)return setError("Allow pop-ups to print prep labels.");
  const initials=batch.employeeInitials||"—";
  win.document.write(`<!doctype html><html><head><title>Prep label</title><style>@page{size:58mm auto;margin:3mm}body{font: bold 10pt Arial;margin:0;width:52mm}h1{font-size:16pt;margin:0 0 6px}p{margin:4px 0;font-size:9pt}.id{font-size:7pt;word-break:break-all}</style></head><body><h1>${String(batch.subRecipeName||batch.name||"PREP").toUpperCase()}</h1><p>PREPPED: ${when(batch.preppedAt||batch.createdAt)}</p><p>USE BY: ${when(batch.expiresAt)}</p><p>BATCH: ${batch.batchId||batch.id}</p><p>STAFF: ${initials}</p><script>window.onload=()=>window.print()<\/script></body></html>`);win.document.close();
 }
 const pullItems=recipes.filter(x=>Number(x.pullQty||0)>0);
 const recentBatches=batches.slice(0,40);
 return <main className="prep-shell">
  <header className="prep-head"><div><small>BURGR LABB · KITCHEN PRODUCTION</small><h1><ChefHat/> Prep & Batch Lists</h1><p>Live prep targets, controlled batch conversion and shelf-life rotation.</p></div><div className="prep-today"><CalendarDays/><strong>{new Date().toLocaleDateString("en-PH",{weekday:"long",month:"short",day:"numeric"})}</strong><span>{production.length} configured prep items</span></div></header>
  {error&&<div className="prep-alert error"><AlertTriangle/>{error}</div>}{message&&<div className="prep-alert success"><CheckCircle2/>{message}</div>}
  <nav className="prep-tabs">{[["production","Daily Production"],["batches","Batch & Shelf Life"],["pull","Evening Pull / Thaw"],["configure","Recipes & Par Levels"],["insights","Prep Insights"]].map(([id,label])=><button key={id} className={tab===id?"active":""} onClick={()=>setTab(id)}>{label}</button>)}</nav>
  {tab==="production"&&<section className="prep-panel">
   <div className="prep-section-title"><div><h2>Today's production sheet</h2><p>Target = day par + reserved booking requirement − usable carryover. Set demand product links to include weekday sales velocity.</p></div><span>{today}</span></div>
   <div className="prep-stats"><div><span>Prep items</span><b>{production.length}</b></div><div><span>Reservations today</span><b>{reservationAccessError?"—":reservationsToday.length}</b></div><div><span>Below buffer</span><b>{low.length}</b></div><div><span>Near / past expiry</span><b>{overdue.length}</b></div></div>
   {reservationAccessError&&<div className="prep-alert warning"><AlertTriangle/> {reservationAccessError}</div>}
   {low.length>0&&<div className="prep-alert warning"><AlertTriangle/> Low-prep buffer: {low.map(x=>x.name+" ("+qty(x.stockOnHand)+" "+x.unit+")").join(" · ")}</div>}
   {STATIONS.map(station=><div className="prep-station" key={station}><h3>{station}</h3>{production.filter(x=>(x.station||"Other")===station).length?production.filter(x=>(x.station||"Other")===station).map(item=><article className="prep-row" key={item.id}><div className="prep-row-name"><strong>{item.name}</strong><small>{item.unit} · Par {qty(item.configuredPar)} · Velocity-adjusted target {qty(item.par)} · On-hand {qty(item.carry)} · Bookings +{qty(item.reserved)} · Sales velocity {qty(item.salesVelocity)}</small></div><div className="prep-target"><span>Recommended</span><b>{qty(item.toPrep)} {item.unit}</b></div><button disabled={busy===item.id||item.toPrep<=0} onClick={()=>createTask(item)}><Plus/> Add to sheet</button></article>):<p className="prep-muted">No configured items for this station.</p>}</div>)}
   <h2 className="prep-subhead">Today's actionable checklist</h2>{tasks.filter(t=>t.businessDate===today).map(task=><article className="prep-task" key={task.id}><div><strong>{task.name}</strong><small>{task.station} · Target {qty(task.plannedQuantity)} · Actual {qty(task.completedQuantity)} · {task.status}</small></div><input type="number" min="0" step="any" value={taskActual[task.id]??task.plannedQuantity??""} onChange={e=>setTaskActual(x=>({...x,[task.id]:e.target.value}))} aria-label="Actual prepped quantity"/><select value={taskEmployee[task.id]||task.assignedEmployeeId||actor} onChange={e=>setTaskEmployee(x=>({...x,[task.id]:e.target.value}))}><option value={actor}>Current employee</option>{staff.filter(m=>m.id!==actor).map(m=><option key={m.id} value={m.id}>{m.name||m.displayName||m.email||m.id}</option>)}</select><button disabled={busy===task.id||task.status==="completed"} onClick={()=>taskAction(task,true)}><CheckCircle2/> Done</button><button className="secondary" disabled={busy===task.id} onClick={()=>taskAction(task,false)}><Clock3/> Start</button></article>)}{!tasks.some(t=>t.businessDate===today)&&<p className="prep-muted">No tasks added yet. Add recommended quantities above.</p>}
  </section>}
  {tab==="batches"&&<section className="prep-panel"><div className="prep-section-title"><div><h2>Complete a prep batch</h2><p>Atomic raw ingredient OUT + sub-recipe IN with actual-yield variance and expiry.</p></div></div><div className="prep-batch-form"><label>Sub-recipe<select value={selected} onChange={e=>{setSelected(e.target.value);setActual("");}}><option value="">Choose configured sub-recipe</option>{recipes.map(x=><option key={x.id} value={x.id}>{x.name} · {qty(x.stockOnHand)} {x.unit} on hand</option>)}</select></label><label>Scale<select value={multiplier} onChange={e=>setMultiplier(e.target.value)}><option value="0.5">0.5×</option><option value="1">1×</option><option value="2">2×</option><option value="custom">Custom</option></select></label>{multiplier==="custom"&&<label>Custom multiplier<input type="number" min="0.01" step="0.01" value={customMultiplier} onChange={e=>setCustomMultiplier(e.target.value)}/></label>}<label>Actual output ({selectedItem?.unit||"unit"})<input type="number" min="0.001" step="any" value={actual} onChange={e=>setActual(e.target.value)} placeholder={expected?String(expected):"Actual yield"}/></label><div className="prep-yield"><span>Expected yield</span><b>{qty(expected)} {selectedItem?.unit||""}</b><span>Variance</span><b>{actual===""?"—":(actualYield-expected>=0?"+":"")+qty(actualYield-expected)}</b></div><button disabled={busy==="batch"||!selectedItem||actual===""} onClick={completeBatch}><PackageCheck/> {busy==="batch"?"Posting…":"Complete Batch"}</button></div>
   <div className="prep-hold-form"><h3>Start line hold timer</h3><select value={holdItem} onChange={e=>setHoldItem(e.target.value)}><option value="">Select prep item</option>{recipes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select><input value={holdLabel} onChange={e=>setHoldLabel(e.target.value)} placeholder="Line label (e.g. crispy bacon)"/><input type="number" min="1" value={holdMinutes} onChange={e=>setHoldMinutes(e.target.value)} placeholder="Minutes"/><button disabled={busy==="hold"||!holdItem} onClick={()=>startHold(recipes.find(x=>x.id===holdItem))}><Clock3/> Start timer</button></div>
   <h2 className="prep-subhead">Active batches · FEFO order</h2>{holds.map(timer=><article className={"prep-batch-row "+(expiryState(timer.holdExpiresAt,now))} key={timer.id}><div><strong>{timer.name}</strong><small>Line hold · Started {when(timer.holdStartedAt)} · Due {when(timer.holdExpiresAt)}</small></div><span>{expiryState(timer.holdExpiresAt,now)==="expired"?"EXPIRED":expiryState(timer.holdExpiresAt,now)==="amber"?"15 MIN LEFT":"HOLDING"}</span><button className="secondary" disabled={busy===timer.id} onClick={()=>clearHold(timer)}>Clear timer</button></article>)}{activeBatches.sort((a,b)=>(stamp(a.expiresAt)?.getTime()||0)-(stamp(b.expiresAt)?.getTime()||0)).map(batch=><article className={"prep-batch-row "+expiryState(batch.expiresAt,now)} key={batch.id}><div><strong>{batch.subRecipeName}</strong><small>{qty(batch.remainingQty??batch.actualYield)} {batch.outputUnit} · Prepped {when(batch.preppedAt)} · Use by {when(batch.expiresAt)} · {batch.employeeInitials||"—"}</small></div><span>{expiryState(batch.expiresAt,now)==="amber"?"EXPIRING SOON":"ACTIVE"}</span><button onClick={()=>printLabel(batch)}><Printer/> Label</button></article>)}
   {recentBatches.filter(b=>b.status==="completed"&&expiryState(b.expiresAt,now)==="expired"&&Number(b.remainingQty??b.actualYield)>0).map(batch=><article className="prep-batch-row expired" key={batch.id}><div><strong>{batch.subRecipeName}</strong><small>Expired · {qty(batch.remainingQty??batch.actualYield)} {batch.outputUnit} · {when(batch.expiresAt)}</small></div><button disabled={busy===batch.id} onClick={()=>discardExpired(batch)}><Trash2/> Mark Expired & Discard</button></article>)}
  </section>}
  {tab==="pull"&&<section className="prep-panel"><h2>Evening Pull / Thaw Sheet</h2><p>Closing shift pull quantities are configured per sub-recipe; confirm actual transfer to the chiller.</p>{pullItems.map(item=><article className="prep-row" key={item.id}><div><strong>{item.name}</strong><small>Freezer → Chiller · Pull target {qty(item.pullQty)} {item.unit}</small></div><button disabled={busy===item.id} onClick={async()=>{setBusy(item.id);try{await addDoc(collection(db,...ROOT,"prepTasks"),{itemId:item.id,name:"Pull / thaw "+item.name,station:"Evening Pull / Thaw",plannedQuantity:Number(item.pullQty),status:"completed",completedQuantity:Number(item.pullQty),businessDate:today,createdBy:actor,preppedBy:actor,completedAt:serverTimestamp(),createdAt:serverTimestamp()});setMessage("Pull / thaw confirmation recorded.");}catch(e){setErr(e)}finally{setBusy("")}}}><CheckCircle2/> Confirm pulled</button></article>)}{!pullItems.length&&<p className="prep-muted">Configure a pull quantity on a sub-recipe to add it to this sheet.</p>}</section>}
  {tab==="configure"&&<section className="prep-panel"><h2>Configure sub-recipe, par levels & shelf life</h2><p>Only real configured recipes appear on production sheets. No default prep quantities are assumed.</p><form onSubmit={createSubRecipe} className="prep-config"><label>Prep item name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="House Burger Sauce / Portioned 120g Patties"/></label><label>Expected output per 1× batch<input required type="number" min="0.001" step="any" value={form.batchYield} onChange={e=>setForm({...form,batchYield:e.target.value})}/></label><label>Output unit<input required value={form.unit} onChange={e=>setForm({...form,unit:e.target.value})} placeholder="ml, pcs, g"/></label><label>Station<select value={form.station} onChange={e=>setForm({...form,station:e.target.value})}>{STATIONS.map(x=><option key={x}>{x}</option>)}</select></label><label>Shelf life (hours)<input required type="number" min="0.1" step="0.1" value={form.shelfLifeHours} onChange={e=>setForm({...form,shelfLifeHours:e.target.value})} placeholder="Enter configured shelf life"/></label><label>Line hold minutes<input type="number" min="1" value={form.holdMinutes} onChange={e=>setForm({...form,holdMinutes:e.target.value})} placeholder="Optional"/></label><label>Mid-shift buffer<input type="number" min="0" step="any" value={form.bufferQty} onChange={e=>setForm({...form,bufferQty:e.target.value})}/></label><label>Demand product IDs (comma-separated)<input value={form.demandProductIds} onChange={e=>setForm({...form,demandProductIds:e.target.value})} placeholder="Link existing POS product IDs"/></label><label>Reserved units per guest<input type="number" min="0" step="any" value={form.reservationUnitsPerGuest} onChange={e=>setForm({...form,reservationUnitsPerGuest:e.target.value})}/></label><label>Evening pull qty<input type="number" min="0" step="any" value={form.pullQty} onChange={e=>setForm({...form,pullQty:e.target.value})}/></label><h3>Day-of-week par levels ({form.unit})</h3><div className="prep-par-grid">{DAYS.map(d=><label key={d}>{d}<input type="number" min="0" step="any" value={form.parByDay[d]} onChange={e=>updatePar(d,e.target.value)}/></label>)}</div><h3>Raw ingredient recipe (per 1× batch)</h3>{recipe.map((line,i)=><div className="prep-recipe-line" key={i}><select value={line.ingredientId} onChange={e=>setRecipe(r=>r.map((x,j)=>j===i?{...x,ingredientId:e.target.value}:x))}><option value="">Select raw ingredient</option>{raw.map(x=><option key={x.id} value={x.id}>{x.name} ({x.unit})</option>)}</select><input type="number" min="0.0001" step="any" value={line.quantity} onChange={e=>setRecipe(r=>r.map((x,j)=>j===i?{...x,quantity:e.target.value}:x))} placeholder="Quantity per batch"/><button type="button" className="secondary" onClick={()=>setRecipe(r=>r.filter((_,j)=>j!==i))}>Remove</button></div>)}<button type="button" className="secondary" onClick={addRecipeLine}><Plus/> Add ingredient</button><button type="submit" disabled={busy==="configure"||!raw.length}><CheckCircle2/> Save sub-recipe configuration</button></form></section>}
  {tab==="insights"&&<section className="prep-panel"><h2>Prep productivity & waste insights</h2><div className="prep-stats"><div><span>Completed batches</span><b>{batches.filter(x=>x.status==="completed").length}</b></div><div><span>Expired / discarded</span><b>{batches.filter(x=>x.status==="discarded").length}</b></div><div><span>Yield loss cost</span><b>{money(batches.reduce((n,x)=>n+Number(x.varianceCost||0),0))}</b></div><div><span>Prep tasks done</span><b>{tasks.filter(x=>x.status==="completed").length}</b></div></div><h3>Recent batch history</h3>{recentBatches.map(b=><article className="prep-batch-row" key={b.id}><div><strong>{b.subRecipeName||b.name}</strong><small>{when(b.createdAt)} · {qty(b.actualYield)} / {qty(b.plannedYield)} {b.outputUnit} · variance {qty(b.variance)}</small></div><span>{b.status}</span></article>)}</section>}
 </main>;
}
