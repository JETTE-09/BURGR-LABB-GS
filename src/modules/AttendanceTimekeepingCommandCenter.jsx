import React,{useEffect,useMemo,useState} from "react";
import {collection,doc,onSnapshot,query,where} from "firebase/firestore";
import {auth,db} from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import {Search,CalendarDays,Clock3,Users,AlertTriangle,Download,RefreshCw,ChevronRight,ShieldCheck,LockKeyhole,ArrowRightLeft,FileClock,PanelRight,Timer,MapPin,ClipboardCheck} from "lucide-react";
import "./attendance-timekeeping-command-center.css";

const STORE = STORE_ID;
const root=STORE_ROOT;
const ref=(...p)=>collection(db,...root,...p);
const dateKey=d=>{const x=new Date(d);return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;};
const today=dateKey(new Date());
const asDate=v=>v?.toDate?v.toDate():v instanceof Date?v:null;
const stamp=v=>asDate(v)?.toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})||"—";
const mins=(a,b)=>Math.max(0,Math.round((b-a)/60000));
const duration=n=>{const h=Math.floor(n/60),m=n%60;return `${h}h ${String(m).padStart(2,"0")}m`;};
const money=n=>`₱${Number(n||0).toLocaleString("en-PH",{maximumFractionDigits:2})}`;
const typeLabel=t=>(t||"event").replaceAll("_"," ");
const csv=v=>`"${String(v??"").replaceAll('"','""')}"`;

export default function AttendanceTimekeepingCommandCenter(){
 const user=auth.currentUser;
 const [profile,setProfile]=useState(null),[members,setMembers]=useState([]),[events,setEvents]=useState([]),[states,setStates]=useState([]),[shifts,setShifts]=useState([]),[payroll,setPayroll]=useState([]);
 const [loading,setLoading]=useState(true),[error,setError]=useState("");
 const [day,setDay]=useState(today),[periodEnd,setPeriodEnd]=useState(today),[shiftFilter,setShiftFilter]=useState("All shifts"),[branch,setBranch]=useState("All branches"),[status,setStatus]=useState("All statuses"),[search,setSearch]=useState("");
 const [view,setView]=useState("Daily Punches & Breaks"),[selected,setSelected]=useState(""),[inspector,setInspector]=useState("Timeline");
 const [showInfo,setShowInfo]=useState("");
 const owner=profile?.role==="owner"&&profile?.active===true;

 useEffect(()=>{if(!user){setLoading(false);setError("Sign in to view attendance.");return;}
 return onSnapshot(doc(db,...root,"members",user.uid),s=>{setProfile(s.exists()?s.data():null);setLoading(false);},e=>{setError(e.message);setLoading(false);});},[user?.uid]);
 useEffect(()=>{if(!user||!profile?.active)return;
 const stops=[];
 const ownEvents=owner?ref("workforce","attendance","records"):query(ref("workforce","attendance","records"),where("employeeUid","==",user.uid));
 const ownShifts=owner?ref("workforce","shifts","records"):query(ref("workforce","shifts","records"),where("employeeUid","==",user.uid));
 stops.push(onSnapshot(ownEvents,s=>setEvents(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError(e.message)));
 stops.push(onSnapshot(ownShifts,s=>setShifts(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError(e.message)));
 stops.push(onSnapshot(doc(db,...root,"workforce","attendanceState","records",user.uid),s=>setStates(s.exists()?[{id:user.uid,...s.data()}]:[]),e=>setError(e.message)));
 if(owner){
  stops.push(onSnapshot(ref("members"),s=>setMembers(s.docs.map(d=>({uid:d.id,...d.data()}))),e=>setError(e.message)));
  stops.push(onSnapshot(ref("workforce","attendanceState","records"),s=>setStates(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError(e.message)));
  stops.push(onSnapshot(ref("workforce","payroll","runs"),s=>setPayroll(s.docs.map(d=>({id:d.id,...d.data()}))),e=>setError(e.message)));
 }
 return()=>stops.forEach(stop=>stop());
 },[user?.uid,profile?.active,owner]);

 const memberById=useMemo(()=>new Map(members.map(m=>[m.uid,m])),[members]);
 const stateById=useMemo(()=>new Map(states.map(s=>[s.id,s])),[states]);
 const people=owner?members.filter(m=>m.active===true):profile?[{uid:user?.uid,...profile}]:[];
 const branches=useMemo(()=>[...new Set([...members.map(m=>m.branch),...shifts.map(s=>s.branch)].filter(Boolean))].sort(),[members,shifts]);
 const dayEvents=useMemo(()=>events.filter(e=>{const d=asDate(e.createdAt);return d&&dateKey(d)===day;}),[events,day]);
 const rows=useMemo(()=>{
  const ids=new Set([...dayEvents.map(e=>e.employeeUid),...shifts.filter(s=>s.date===day).map(s=>s.employeeUid),...people.map(m=>m.uid)]);
  return [...ids].map(uid=>{
   const member=memberById.get(uid)||people.find(m=>m.uid===uid)||{};
   const ev=dayEvents.filter(e=>e.employeeUid===uid).sort((a,b)=>(asDate(a.createdAt)?.getTime()||0)-(asDate(b.createdAt)?.getTime()||0));
   const sh=shifts.find(s=>s.employeeUid===uid&&s.date===day);
   const state=stateById.get(uid)?.status||"out";
   let first=null,last=null,breakStart=null,breakMins=0,worked=0,open=false;
   ev.forEach(e=>{const t=asDate(e.createdAt);if(!t)return;if(e.type==="clock_in"){first=t;open=true;}if(e.type==="break_start")breakStart=t;if(e.type==="break_end"&&breakStart){breakMins+=mins(breakStart,t);breakStart=null;}if(e.type==="clock_out"){last=t;open=false;}});
   if(first){const end=last||new Date();worked=Math.max(0,mins(first,end)-breakMins);}
   const planned=sh?.startTime&&sh?.endTime?(()=>{const [a,b]=sh.startTime.split(":").map(Number),[c,d]=sh.endTime.split(":").map(Number);return Math.max(0,c*60+d-a*60-b);})():0;
   const late=sh&&first?Math.max(0,first.getHours()*60+first.getMinutes()-(Number(sh.startTime?.slice(0,2)||0)*60+Number(sh.startTime?.slice(3,5)||0))):0;
   const flagged=(!ev.length&&sh)||state==="working"&&!ev.some(e=>e.type==="clock_in")||state==="break"&&breakStart;
   return {uid,name:member.displayName||member.email||uid,branch:member.branch||sh?.branch||"—",role:member.role||"—",station:sh?.station||member.station||"—",first,last,breakMins,worked,planned,late,state,ev,sh,flagged,payRate:Number(sh?.payRate??member.baseRate??0)};
  });
 },[dayEvents,shifts,people,memberById,stateById,day]);
 const filtered=useMemo(()=>rows.filter(r=>{
  const q=search.toLowerCase().trim();
  const matches=!q||[r.name,r.uid,r.station,r.branch,r.role,...r.ev.map(e=>e.terminalId||e.deviceId||"")].join(" ").toLowerCase().includes(q);
  const matchBranch=branch==="All branches"||r.branch===branch;
  const matchShift=shiftFilter==="All shifts"||r.sh?.shiftName===shiftFilter||r.sh?.shift===shiftFilter;
  const matchStatus=status==="All statuses"||(status==="Clocked In"&&r.state==="working")||(status==="On Break"&&r.state==="break")||(status==="Missing Punch"&&r.flagged)||(status==="Open Shift"&&r.state!=="out")||(status==="Clocked Out"&&r.state==="out");
  return matches&&matchBranch&&matchShift&&matchStatus;
 }).sort((a,b)=>a.name.localeCompare(b.name)),[rows,search,branch,shiftFilter,status]);
 const active=rows.filter(r=>r.state==="working").length,breaks=rows.filter(r=>r.state==="break").length,exceptions=rows.filter(r=>r.flagged||r.late>0).length;
 const totalMinutes=rows.reduce((n,r)=>n+r.worked,0),cost=rows.reduce((n,r)=>n+r.worked/60*r.payRate,0);
 const current=filtered.find(r=>r.uid===selected)||filtered[0]||rows.find(r=>r.uid===selected);
 const selectRow=r=>{setSelected(r.uid);setInspector("Timeline");};
 const exportRows=()=>{const header=["Employee","Employee ID","Branch","Station","Clock in","Break minutes","Clock out","Actual hours","Scheduled hours","Late minutes","Status"];const data=filtered.map(r=>[r.name,r.uid,r.branch,r.station,stamp(r.first),r.breakMins,stamp(r.last), (r.worked/60).toFixed(2),(r.planned/60).toFixed(2),r.late,r.state]);const blob=new Blob([[header,...data].map(row=>row.map(csv).join(",")).join("\n")],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=`attendance-${day}.csv`;a.click();URL.revokeObjectURL(url);};
 const showUnavailable=label=>setShowInfo(label);
 if(loading)return <div className="atcc-loading">Loading attendance records…</div>;
 if(!profile?.active)return <div className="atcc-loading">Attendance access is unavailable for this account. {error}</div>;
 return <main className="atcc">
  <header className="atcc-head"><div><div className="atcc-eyebrow">PEOPLE & WORKFORCE / TIME CONTROL</div><h1>Attendance & Timekeeping</h1><p>Live attendance, punch history and payroll-period review.</p></div><div className="atcc-head-actions"><span className="atcc-live"><i/> LIVE DATA</span><button onClick={exportRows}><Download size={15}/> Export timesheet</button></div></header>
  {error&&<div className="atcc-alert">{error}</div>}
  <section className="atcc-toolbar">
   <nav className="atcc-tabs">{["Live Shift Roster","Daily Punches & Breaks","Timesheets & Pay Period","Exceptions & Missing Punches","Overtime & Shift Swaps"].map(x=><button key={x} className={view===x?"active":""} onClick={()=>setView(x)}>{x}</button>)}</nav>
   <div className="atcc-filters"><label><CalendarDays size={14}/><input type="date" value={day} onChange={e=>setDay(e.target.value)}/></label><label><span>TO</span><input type="date" value={periodEnd} onChange={e=>setPeriodEnd(e.target.value)} min={day}/></label><select value={shiftFilter} onChange={e=>setShiftFilter(e.target.value)}><option>All shifts</option>{["Morning / Prep","Lunch Rush","Afternoon / Meriyenda","Dinner / Close"].map(x=><option key={x}>{x}</option>)}</select><select value={branch} onChange={e=>setBranch(e.target.value)}><option>All branches</option>{branches.map(x=><option key={x}>{x}</option>)}</select><div className="atcc-search"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Employee, ID, station, terminal…"/></div><select value={status} onChange={e=>setStatus(e.target.value)}><option>All statuses</option>{["Clocked In","On Break","Clocked Out","Missing Punch","Open Shift"].map(x=><option key={x}>{x}</option>)}</select></div>
   <div className="atcc-utilities"><button onClick={()=>showUnavailable("Manual punch adjustments require a manager-approved, append-only amendment workflow. That backend is not yet available; original punch records remain untouched.")}>＋ Manual punch / adjustment <LockKeyhole size={13}/></button><button onClick={()=>showUnavailable("Shift swaps and leave requests are not yet connected to an audited approval workflow. Existing saved shifts are displayed read-only.")}>＋ Shift swap / leave</button><button onClick={()=>showUnavailable("Kiosk mode and employee PIN verification are not configured in the current attendance backend.")}>Kiosk mode <LockKeyhole size={13}/></button><span className="atcc-scope">SCOPE: {owner?"STORE-WIDE":"MY RECORDS"}</span></div>
  </section>
  <section className="atcc-kpis">
   <article><span><Users size={15}/> CLOCKED IN</span><strong>{active}</strong><small>{breaks} currently on break · {people.length} active profiles</small></article>
   <article><span><Clock3 size={15}/> RECORDED HOURS</span><strong>{duration(totalMinutes)}</strong><small>Breaks tagged: {duration(rows.reduce((n,r)=>n+r.breakMins,0))}</small></article>
   <article><span><Timer size={15}/> OVERTIME / LATE</span><strong>{rows.reduce((n,r)=>n+Math.max(0,r.worked-r.planned),0)>0?duration(rows.reduce((n,r)=>n+Math.max(0,r.worked-r.planned),0)):"—"}</strong><small>{rows.filter(r=>r.late>0).length} scheduled late arrivals · not payroll-approved</small></article>
   <article><span><AlertTriangle size={15}/> EXCEPTIONS</span><strong>{exceptions}</strong><small>Missing or late records requiring review</small></article>
   <article><span><ClipboardCheck size={15}/> LABOR ACCRUAL</span><strong>{money(cost)}</strong><small>Estimate from recorded hours × available shift/profile rate</small></article>
  </section>
  <section className="atcc-main">
   <div className="atcc-ledger">
    <div className="atcc-section-head"><div><h2>{view}</h2><p>{filtered.length} employees in selected date and scope · original events are immutable</p></div><button onClick={()=>{setSearch("");setStatus("All statuses");setShiftFilter("All shifts");setBranch("All branches");}}><RefreshCw size={14}/> Reset filters</button></div>
    {view==="Timesheets & Pay Period"&&<div className="atcc-note">Period view is a review workspace. The current ledger is date-filtered; payroll-run totals and approval status remain in HR & Payroll.</div>}
    {view==="Overtime & Shift Swaps"&&<div className="atcc-note">Overtime is an estimate from recorded versus scheduled minutes. No overtime or shift-swap approval record is created here.</div>}
    {view==="Exceptions & Missing Punches"&&<div className="atcc-note">Showing potential exceptions only. A supervisor must verify source records before any correction is made.</div>}
    <div className="atcc-table-wrap"><table><thead><tr><th>EMPLOYEE / ID</th><th>BRANCH · STATION</th><th>CLOCK IN</th><th>BREAK</th><th>CLOCK OUT</th><th>ACTUAL / PLAN</th><th>VERIFICATION</th><th>STATUS</th></tr></thead><tbody>
    {(view==="Exceptions & Missing Punches"?filtered.filter(r=>r.flagged||r.late>0):filtered).map(r=><tr key={r.uid} className={current?.uid===r.uid?"selected":""} onClick={()=>selectRow(r)}><td><strong>{r.name}</strong><small>{r.uid}</small></td><td>{r.branch}<small>{r.station}</small></td><td>{stamp(r.first)}</td><td>{r.breakMins?duration(r.breakMins):"—"}</td><td>{stamp(r.last)}</td><td>{duration(r.worked)}<small>{r.planned?duration(r.planned):"No shift saved"}</small></td><td>{r.ev.some(e=>e.source||e.terminalId||e.deviceId)?r.ev.map(e=>e.source||e.terminalId||e.deviceId).filter(Boolean).join(", "):"Not recorded"}</td><td><span className={`atcc-status ${r.flagged||r.late>0?"warn":r.state==="working"?"good":"neutral"}`}>{r.flagged?"Review":r.state==="working"?"Clocked in":r.state==="break"?"On break":"Clocked out"}</span></td></tr>)}
    {!filtered.length&&<tr><td colSpan="8" className="atcc-empty">No attendance or scheduled shift records match this scope.</td></tr>}
    </tbody></table></div>
   </div>
   <aside className="atcc-inspector">
    <div className="atcc-inspector-title"><div><span>EMPLOYEE INSPECTOR</span><h2>{current?.name||"Select an employee"}</h2><small>{current?.uid||"No selected record"}</small></div><PanelRight size={18}/></div>
    {current?<><div className="atcc-identity"><span>{current.role}</span><span>{current.branch}</span><span>{current.state.toUpperCase()}</span></div><nav className="atcc-inner-tabs">{["Timeline","Station","Hours & Breaks","Audit"].map(x=><button key={x} className={inspector===x?"active":""} onClick={()=>setInspector(x)}>{x}</button>)}</nav>
    {inspector==="Timeline"&&<div className="atcc-timeline">{[...current.ev].sort((a,b)=>(asDate(a.createdAt)?.getTime()||0)-(asDate(b.createdAt)?.getTime()||0)).map(e=><div className="atcc-event" key={e.id}><i/><div><strong>{typeLabel(e.type)}</strong><small>{stamp(e.createdAt)}</small>{e.note&&<p>{e.note}</p>}<small>{e.terminalId||e.deviceId||e.source||"Source not captured"}</small></div></div>)}{!current.ev.length&&<p className="atcc-muted">No punch events for this employee on the selected date.</p>}</div>}
    {inspector==="Station"&&<div className="atcc-detail"><span>ASSIGNED STATION</span><strong>{current.station}</strong><span>SHIFT</span><strong>{current.sh?.startTime&&current.sh?.endTime?`${current.sh.startTime}–${current.sh.endTime}`:"No shift linked"}</strong><span>BRANCH</span><strong>{current.branch}</strong><p>Station segments and transfers are not present in the current punch schema.</p></div>}
    {inspector==="Hours & Breaks"&&<div className="atcc-detail"><span>RECORDED WORK</span><strong>{duration(current.worked)}</strong><span>SCHEDULED</span><strong>{current.planned?duration(current.planned):"Not scheduled"}</strong><span>BREAK DURATION</span><strong>{duration(current.breakMins)}</strong><span>ESTIMATED COST</span><strong>{money(current.worked/60*current.payRate)}</strong><p>Regular, overtime, holiday and statutory premiums are not calculated here. See HR & Payroll for reviewed payroll runs.</p></div>}
    {inspector==="Audit"&&<div className="atcc-timeline">{current.ev.map(e=><div className="atcc-event" key={e.id}><i/><div><strong>{e.id}</strong><small>Recorded {stamp(e.createdAt)}</small><small>Actor: {e.createdBy||e.employeeUid||"Not recorded"}</small></div></div>)}<p className="atcc-muted">Raw punch events are displayed read-only. No edit or delete operation is available.</p></div>}
    <div className="atcc-inspector-actions"><button onClick={()=>showUnavailable("Timesheet approval is not implemented in the current backend. No approval status was changed.")}>Approve row <LockKeyhole size={13}/></button><button onClick={()=>showUnavailable("Punch correction is disabled until an append-only amendment collection, RBAC approval and audit trail are implemented.")}>Edit punch <LockKeyhole size={13}/></button><button onClick={()=>{window.history.pushState({},"",`?section=people&module=Staff%20%2F%20Employees`);window.dispatchEvent(new PopStateEvent("popstate"));}}>Open Staff / Employees <ChevronRight size={13}/></button></div></>:<p className="atcc-muted">Choose a ledger row to inspect its saved events.</p>}
   </aside>
  </section>
  <footer className="atcc-dock"><div><span>EXCEPTIONS</span><strong>{exceptions} require review</strong></div><div><button onClick={()=>showUnavailable("Approved attendance hours cannot be pushed into HR & Payroll yet. No records were transferred.")}>Push approved hours <LockKeyhole size={13}/></button><button onClick={exportRows}><Download size={14}/> Export attendance pack</button></div><div><span>PAYROLL WINDOW</span><strong>{day} → {periodEnd}</strong></div><div><span>TERMINAL SYNC</span><strong>Not connected</strong></div><div><span>LAST UPDATE</span><strong>{new Date().toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})} · live listener</strong></div></footer>
  {showInfo&&<div className="atcc-modal-backdrop" onClick={()=>setShowInfo("")}><section className="atcc-modal" onClick={e=>e.stopPropagation()}><div><ShieldCheck size={20}/><h3>Workflow not enabled</h3></div><p>{showInfo}</p><button onClick={()=>setShowInfo("")}>Close</button></section></div>}
 </main>;
}
