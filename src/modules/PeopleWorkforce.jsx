import React, { useEffect, useMemo, useState } from "react";
import {
  addDoc, collection, doc, onSnapshot, query, where, serverTimestamp, setDoc
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { recordAuditEvent } from "../services/auditLog";
import { buildApprovedTimecards, summarizePayrollTimecards } from "../services/payrollEngine";
import { recordAttendanceTransaction, updatePayrollStatusTransaction, saveEmployeeProfileTransaction, setEmployeeActiveTransaction, payrollTransitions } from "../services/workforceTransactions";
import { Users, CalendarDays, Clock3, UserPlus, RefreshCw, Wallet, ClipboardList } from "lucide-react";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const memberRef = () => collection(db, ...ROOT, "members");
const shiftsRef = () => collection(db, ...ROOT, "workforce", "shifts", "records");
const attendanceRef = () => collection(db, ...ROOT, "workforce", "attendance", "records");
const attendanceStatesRef = () => collection(db, ...ROOT, "workforce", "attendanceState", "records");
const payrollRef = () => collection(db, ...ROOT, "workforce", "payroll", "runs");
const attendanceReviewsRef = () => collection(db, ...ROOT, "workforce", "attendanceReviews", "records");
const stamp = value => value?.toDate ? value.toDate() : null;
const dateTime = value => stamp(value)?.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) || "Pending";
const today = () => {
  const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
};
const rolePermissions = role => {
  if (role === "manager") return { sales:{read:true,write:true}, kitchen:{read:true,write:true}, guests:{read:true,write:true}, inventory:{read:true,write:true}, purchasing:{read:true,write:true}, finance:{read:true,write:false}, workforce:{read:true,write:true}, admin:{auditRead:true} };
  if (role === "cashier") return { sales:{read:true,write:true}, kitchen:{read:true,write:false}, guests:{read:true,write:true}, inventory:{read:true,write:false}, purchasing:{read:false,write:false}, finance:{read:false,write:false}, workforce:{read:false,write:false}, admin:{auditRead:false} };
  if (role === "kitchen") return { sales:{read:true,write:false}, kitchen:{read:true,write:true}, guests:{read:false,write:false}, inventory:{read:true,write:false}, purchasing:{read:false,write:false}, finance:{read:false,write:false}, workforce:{read:false,write:false}, admin:{auditRead:false} };
  return { sales:{read:true,write:false}, kitchen:{read:true,write:false}, guests:{read:false,write:false}, inventory:{read:false,write:false}, purchasing:{read:false,write:false}, finance:{read:false,write:false}, workforce:{read:false,write:false}, admin:{auditRead:false} };
};
const money = value => `₱${Number(value || 0).toLocaleString("en-PH", {minimumFractionDigits:2, maximumFractionDigits:2})}`;
const views = {
  staff: { title: "Staff / Employees", subtitle: "Employee profiles, employment details and shift planning." },
  attendance: { title: "Attendance & Timekeeping", subtitle: "Clock events and break records. Original attendance events are never edited." },
  payroll: { title: "HR & Payroll", subtitle: "Payroll setup and manually reviewed payroll runs." }
};

export default function PeopleWorkforce({ initialTab = "staff" }) {
  const [members,setMembers] = useState([]);
  const [shifts,setShifts] = useState([]);
  const [attendance,setAttendance] = useState([]);
  const [attendanceState,setAttendanceState] = useState(null);
  const [attendanceStates,setAttendanceStates] = useState([]);
  const [payroll,setPayroll] = useState([]);
  const [attendanceReviews,setAttendanceReviews] = useState([]);
  const [profile,setProfile] = useState(null);
  const [isOwner,setIsOwner] = useState(false);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");

  const [uid,setUid] = useState("");
  const [email,setEmail] = useState("");
  const [name,setName] = useState("");
  const [mobile,setMobile] = useState("");
  const [address,setAddress] = useState("");
  const [emergency,setEmergency] = useState("");
  const [hireDate,setHireDate] = useState(today());
  const [employmentStatus,setEmploymentStatus] = useState("Probationary");
  const [branch,setBranch] = useState("Main");
  const [role,setRole] = useState("cashier");
  const [roleAssignments,setRoleAssignments] = useState("Cashier");
  const [station,setStation] = useState("Front of House");
  const [payType,setPayType] = useState("hourly");
  const [baseRate,setBaseRate] = useState("");
  const [employeeId,setEmployeeId] = useState("");
  const [photoUrl,setPhotoUrl] = useState("");
  const [emergencyName,setEmergencyName] = useState("");
  const [emergencyPhone,setEmergencyPhone] = useState("");
  const [sss,setSss] = useState("");
  const [philHealth,setPhilHealth] = useState("");
  const [pagibig,setPagibig] = useState("");
  const [tin,setTin] = useState("");
  const [payoutMethod,setPayoutMethod] = useState("GCash");
  const [payoutAccountName,setPayoutAccountName] = useState("");
  const [payoutAccountNumber,setPayoutAccountNumber] = useState("");
  const [otMultiplier,setOtMultiplier] = useState("1.25");
  const [nightMultiplier,setNightMultiplier] = useState("1.10");
  const [restMultiplier,setRestMultiplier] = useState("1.30");
  const [regularHolidayMultiplier,setRegularHolidayMultiplier] = useState("2");
  const [specialHolidayMultiplier,setSpecialHolidayMultiplier] = useState("1.30");
  const [mealEntitlement,setMealEntitlement] = useState("1");
  const [mealShiftHours,setMealShiftHours] = useState("8");
  const [healthCertExpiry,setHealthCertExpiry] = useState("");
  const [foodPermitExpiry,setFoodPermitExpiry] = useState("");
  const [clearanceExpiry,setClearanceExpiry] = useState("");
  const [stationTags,setStationTags] = useState("Grill, Fryer, Prep, Cashier");

  const [shiftUid,setShiftUid] = useState("");
  const [shiftDate,setShiftDate] = useState(today());
  const [start,setStart] = useState("09:00");
  const [end,setEnd] = useState("17:00");
  const [shiftStation,setShiftStation] = useState("Front of House");
  const [shiftRate,setShiftRate] = useState("");
  const [shiftNote,setShiftNote] = useState("");

  const [attendanceNote,setAttendanceNote] = useState("");
  const [breakKind,setBreakKind] = useState("unpaid_meal");
  const [breakAllowedMinutes,setBreakAllowedMinutes] = useState("60");
  const [periodStart,setPeriodStart] = useState(today());
  const [periodEnd,setPeriodEnd] = useState(today());
  const [payrollLabel,setPayrollLabel] = useState("Weekly");
  const [payrollGross,setPayrollGross] = useState("");
  const [payrollDeductions,setPayrollDeductions] = useState("0");
  const [payrollNotes,setPayrollNotes] = useState("");

  const tab = views[initialTab] ? initialTab : "staff";
  const user = auth.currentUser;

  useEffect(() => {
    if (!user) {
      setLoading(false);
      setError("Please sign in again.");
      return;
    }
    return onSnapshot(doc(db, ...ROOT, "members", user.uid), snap => {
      const data = snap.exists() ? snap.data() : null;
      setProfile(data);
      setIsOwner(data?.active === true && data?.role === "owner");
      if (!data?.active) setError("Your staff profile is inactive or unavailable.");
      else setError("");
      setLoading(false);
    }, err => {
      setLoading(false);
      setError("Could not verify staff access: " + err.message);
    });
  }, [user?.uid]);

  useEffect(() => {
    if (!user || !profile?.active) return;
    const shiftQuery = isOwner ? shiftsRef() : query(shiftsRef(), where("employeeUid", "==", user.uid));
    const attendanceQuery = isOwner ? attendanceRef() : query(attendanceRef(), where("employeeUid", "==", user.uid));
    const stopShifts = onSnapshot(shiftQuery, snap => {
      setShifts(snap.docs.map(d => ({id:d.id,...d.data()})).sort((a,b) => (a.date || "").localeCompare(b.date || "")));
    }, err => setError("Shift access error: " + err.message));
    const stopAttendance = onSnapshot(attendanceQuery, snap => {
      setAttendance(snap.docs.map(d => ({id:d.id,...d.data()})).sort((a,b) => (stamp(b.createdAt)?.getTime() || 0) - (stamp(a.createdAt)?.getTime() || 0)));
    }, err => setError("Attendance access error: " + err.message));
    const stopAttendanceState = onSnapshot(
      doc(db,...ROOT,"workforce","attendanceState","records",user.uid),
      snap => setAttendanceState(snap.exists() ? snap.data() : null),
      err => setError("Attendance status error: " + err.message)
    );
    return () => { stopShifts(); stopAttendance(); stopAttendanceState(); };
  }, [user?.uid, profile?.active, isOwner]);

  useEffect(() => {
    if (!isOwner) {
      setMembers([]);
      setPayroll([]);
      return;
    }
    const stopMembers = onSnapshot(memberRef(), snap => {
      setMembers(snap.docs.map(d => ({uid:d.id,...d.data()})).sort((a,b) => (a.displayName || "").localeCompare(b.displayName || "")));
    }, err => setError("Staff directory access error: " + err.message));
    const stopPayroll = onSnapshot(payrollRef(), snap => {
      setPayroll(snap.docs.map(d => ({id:d.id,...d.data()})).sort((a,b) => (stamp(b.createdAt)?.getTime() || 0) - (stamp(a.createdAt)?.getTime() || 0)));
    }, err => setError("Payroll access error: " + err.message));
    const stopReviews = onSnapshot(attendanceReviewsRef(), snap => setAttendanceReviews(snap.docs.map(d => ({id:d.id,...d.data()}))), err => setError("Timesheet review access error: " + err.message));
    return () => { stopMembers(); stopPayroll(); stopReviews(); };
  }, [isOwner]);

  useEffect(() => {
    if (!user || !isOwner) {
      setAttendanceStates([]);
      return;
    }
    return onSnapshot(attendanceStatesRef(), snap => {
      setAttendanceStates(snap.docs.map(d => ({id:d.id,...d.data()})));
    }, err => setError("Attendance audit access error: " + err.message));
  }, [user?.uid, isOwner]);

  const activeMembers = useMemo(() => members.filter(m => m.active === true), [members]);

  const attendanceAudit = useMemo(() => {
    if (!isOwner) return [];

    const validTypes = {
      clock_in: "working",
      break_start: "break",
      break_end: "working",
      clock_out: "out"
    };
    const transitions = {
      out: ["clock_in"],
      working: ["break_start", "clock_out"],
      break: ["break_end"]
    };
    const stateByUid = new Map(attendanceStates.map(s => [s.id, s]));
    const eventsByUid = new Map();

    for (const event of attendance) {
      if (!event.employeeUid) continue;
      if (!eventsByUid.has(event.employeeUid)) eventsByUid.set(event.employeeUid, []);
      eventsByUid.get(event.employeeUid).push(event);
    }

    return members.map(member => {
      const uid = member.uid;
      const savedState = stateByUid.get(uid);
      const events = [...(eventsByUid.get(uid) || [])];

      if (savedState) {
        const validState = ["out", "working", "break"].includes(savedState.status);
        return {
          uid,
          name: member.displayName || member.email || uid,
          classification: validState ? "Already initialized" : "Needs review",
          detail: validState ? "State document exists." : "State document has an invalid status."
        };
      }

      if (!events.length) {
        return {
          uid,
          name: member.displayName || member.email || uid,
          classification: "Needs review",
          detail: "No attendance history; current status cannot be established."
        };
      }

      if (events.some(e => !stamp(e.createdAt))) {
        return {
          uid,
          name: member.displayName || member.email || uid,
          classification: "Needs review",
          detail: "One or more events have missing or invalid timestamps."
        };
      }

      events.sort((a,b) => stamp(a.createdAt).getTime() - stamp(b.createdAt).getTime());

      for (let i = 1; i < events.length; i++) {
        if (stamp(events[i-1].createdAt).getTime() === stamp(events[i].createdAt).getTime()) {
          return {
            uid,
            name: member.displayName || member.email || uid,
            classification: "Needs review",
            detail: "Two or more events share the same timestamp."
          };
        }
      }

      let status = "out";
      for (const event of events) {
        if (!validTypes[event.type] || !transitions[status]?.includes(event.type)) {
          return {
            uid,
            name: member.displayName || member.email || uid,
            classification: "Needs review",
            detail: `Invalid event sequence at ${event.type || "unknown event"}.`
          };
        }
        status = validTypes[event.type];
      }

      return {
        uid,
        name: member.displayName || member.email || uid,
        classification: "Safe candidate",
        detail: `History consistently ends at: ${status}. No state document exists.`,
        proposedStatus: status
      };
    });
  }, [isOwner, members, attendance, attendanceStates]);
  const myEvents = attendance.filter(a => a.employeeUid === user?.uid);
  const latestMyEvent = myEvents[0];
  const liveStatus = attendanceState?.status || (
    latestMyEvent?.type === "clock_in" || latestMyEvent?.type === "break_start" || latestMyEvent?.type === "break_end"
      ? (latestMyEvent.type === "break_start" ? "break" : "working")
      : "out"
  );
  const isClockedIn = ["working","break"].includes(liveStatus);
  const onBreak = liveStatus === "break";
  const weekEnd = new Date(`${shiftDate}T12:00:00`);
  weekEnd.setDate(weekEnd.getDate() + 6);
  const weekEndText = `${weekEnd.getFullYear()}-${String(weekEnd.getMonth()+1).padStart(2,"0")}-${String(weekEnd.getDate()).padStart(2,"0")}`;
  const weekShifts = shifts.filter(s => s.date >= shiftDate && s.date <= weekEndText);
  const scheduledCost = weekShifts.reduce((sum,s) => {
    const [sh,sm] = (s.startTime || "00:00").split(":").map(Number);
    const [eh,em] = (s.endTime || "00:00").split(":").map(Number);
    const hours = Math.max(0, (eh*60+em)-(sh*60+sm))/60;
    const employee = members.find(m => m.uid === s.employeeUid);
    return sum + (Number(s.payRate) > 0 ? hours * Number(s.payRate) : hours * Number(employee?.baseRate || 0));
  }, 0);

  async function addStaff(e) {
    e.preventDefault();
    if (!isOwner) return;
    const cleanUid = uid.trim();
    if (!cleanUid || !name.trim() || !email.trim()) return setError("Enter the existing Firebase Auth UID, staff name and email.");
    if (baseRate !== "" && (!Number.isFinite(Number(baseRate)) || Number(baseRate) < 0)) return setError("Enter a valid non-negative pay rate.");
    setBusy(true); setError(""); setMessage("");
    try {
      await saveEmployeeProfileTransaction({ db, store:STORE, employeeUid:cleanUid, actorUid:user.uid, profile:{ employeeId:employeeId.trim(), displayName:name.trim(), photoUrl:photoUrl.trim(), email:email.trim().toLowerCase(), mobile:mobile.trim(), homeAddress:address.trim(), emergencyContact:emergency.trim(), emergencyName:emergencyName.trim(), emergencyPhone:emergencyPhone.trim(), hireDate, employmentStatus, branch:branch.trim(), role, roleAssignments:roleAssignments.split(",").map(x=>x.trim()).filter(Boolean), station, stationTags:stationTags.split(",").map(x=>x.trim()).filter(Boolean), payType, baseRate:baseRate === "" ? null : Number(baseRate), payMultipliers:{ overtime:Number(otMultiplier), nightDifferential:Number(nightMultiplier), restDay:Number(restMultiplier), regularHoliday:Number(regularHolidayMultiplier), specialHoliday:Number(specialHolidayMultiplier) }, governmentIds:{ sss:sss.trim(), philHealth:philHealth.trim(), pagibig:pagibig.trim(), tin:tin.trim() }, payout:{ method:payoutMethod, accountName:payoutAccountName.trim(), accountNumber:payoutAccountNumber.trim() }, shiftMeal:{ quantity:Number(mealEntitlement), requiredHours:Number(mealShiftHours), linkedLog:"inventory/waste/records" }, compliance:{ healthCertificateExpiry:healthCertExpiry || null, foodHandlerPermitExpiry:foodPermitExpiry || null, clearanceExpiry:clearanceExpiry || null }, permissions:rolePermissions(role) } });
      try { await recordAuditEvent(db, { module: "HR", actionCode: "hr.employee_profile_edited", targetRecordId: cleanUid, severity: "WARNING", summary: "Employee profile or pay configuration edited", newValue: { baseRate: baseRate === "" ? null : Number(baseRate), payType, role, roleAssignments: roleAssignments.split(",").map(x=>x.trim()).filter(Boolean) }, terminalId: "Web-Admin" }); } catch (auditError) { console.error("Audit event could not be saved:", auditError); }
      setUid(""); setEmail(""); setName(""); setMobile(""); setAddress(""); setEmergency(""); setBaseRate("");
      setMessage("Employee profile saved. Existing profile fields and permissions were merged, not replaced.");
    } catch(err) { setError("Could not save employee profile: " + err.message); }
    finally { setBusy(false); }
  }

  async function toggleStaff(member) {
    if (!isOwner || member.role === "owner") return;
    setError(""); setMessage("");
    try {
      await setEmployeeActiveTransaction({ db, store:STORE, employeeUid:member.uid, actorUid:user.uid, active:member.active !== true });
      setMessage("Employee status updated.");
    } catch(err) { setError("Could not update employee: " + err.message); }
  }

  async function addShift(e) {
    e.preventDefault();
    const employee = activeMembers.find(m => m.uid === shiftUid);
    if (!isOwner || !employee) return setError("Select an active employee.");
    if (!shiftDate || !start || !end || end <= start) return setError("Enter a valid date and end time later than start time.");
    const rate = shiftRate === "" ? Number(employee.baseRate || 0) : Number(shiftRate);
    if (!Number.isFinite(rate) || rate < 0) return setError("Enter a valid shift pay rate.");
    if (employee.stationTags?.length && !employee.stationTags.includes(shiftStation)) return setError("This employee is not certified for the selected station.");
    const overlap = shifts.some(s => s.employeeUid === employee.uid && s.date === shiftDate && s.status !== "cancelled" && start < s.endTime && end > s.startTime);
    if (overlap) return setError("This employee already has an overlapping shift.");
    setBusy(true); setError(""); setMessage("");
    try {
      await addDoc(shiftsRef(), {
        employeeUid:employee.uid, employeeName:employee.displayName || employee.email,
        date:shiftDate, startTime:start, endTime:end, station:shiftStation,
        payRate:rate, note:shiftNote.trim(), status:"scheduled",
        createdAt:serverTimestamp(), createdBy:user.uid
      });
      setShiftNote(""); setMessage("Shift scheduled.");
    } catch(err) { setError("Could not save shift: " + err.message); }
    finally { setBusy(false); }
  }

  async function attendanceEvent(type) {
    if (!user || !profile?.active) return setError("An active staff profile is required.");
    const now = new Date();
    const shift = shifts.find(s => s.employeeUid === user.uid && s.date === today() && s.status === "scheduled");
    const scheduledStart = shift ? new Date(`${shift.date}T${shift.startTime}:00`) : null;
    const lateMinutes = type === "clock_in" && scheduledStart && now > scheduledStart
      ? Math.floor((now.getTime() - scheduledStart.getTime()) / 60000) : 0;
    const currentBreakStart = attendanceState?.breakStartedAt ? new Date(attendanceState.breakStartedAt) : null;
    const breakMinutes = type === "break_end" && currentBreakStart
      ? Math.max(0, Math.round((now.getTime() - currentBreakStart.getTime()) / 60000)) : 0;
    const metadata = {
      clientTimestamp: now.toISOString(),
      sourceDevice: "EMPLOYEE_APP",
      shiftScheduleId: shift?.id || null,
      scheduledStart: shift?.startTime || null,
      lateMinutes,
      ...(type === "break_start" ? { breakKind, breakAllowedMinutes: Number(breakAllowedMinutes) } : {}),
      ...(type === "break_end" ? { breakKind: attendanceState?.breakKind || "unpaid_meal", breakMinutes } : {})
    };
    setBusy(true); setError(""); setMessage("");
    try {
      await recordAttendanceTransaction({ db, store:STORE, employeeUid:user.uid, employeeName:profile.displayName || user.displayName || user.email, type, note:attendanceNote.trim(), actorUid:user.uid, metadata });
      setAttendanceNote("");
      setMessage(`${type.replaceAll("_"," ")} recorded.${type === "clock_in" && lateMinutes ? ` Late by ${lateMinutes} minute(s).` : ""}`);
    } catch(err) { setError("Could not record attendance: " + err.message); }
    finally { setBusy(false); }
  }

  const payrollTimecards = useMemo(() => buildApprovedTimecards({ attendance, reviews:attendanceReviews, members, periodStart, periodEnd }), [attendance, attendanceReviews, members, periodStart, periodEnd]);
  const payrollTimeSummary = useMemo(() => summarizePayrollTimecards(payrollTimecards), [payrollTimecards]);
  async function reviewTimecard(row, overtimeApproved = false) {
    if (!isOwner || !row?.employeeUid) return;
    const key = row.employeeUid + "_" + row.date;
    setBusy(true); setError(""); setMessage("");
    try {
      await setDoc(doc(attendanceReviewsRef(), key), { key, employeeUid:row.employeeUid, employeeName:row.employee?.displayName || row.employee?.email || row.employeeUid, date:row.date, status:"Approved", overtimeApproved, reviewedBy:user.uid, reviewedAt:serverTimestamp(), updatedAt:serverTimestamp() });
      try { await recordAuditEvent(db, { module: "HR", actionCode: "hr.timesheet_review_approved", targetRecordId: key, severity: "WARNING", summary: "Timesheet reviewed and approved", newValue: { employeeUid: row.employeeUid, date: row.date, overtimeApproved }, terminalId: "Web-Admin" }); } catch (auditError) { console.error("Audit event could not be saved:", auditError); }
      setMessage("Timesheet review saved. Original punch events remain unchanged.");
    } catch(err) { setError("Could not save timesheet review: " + err.message); }
    finally { setBusy(false); }
  }

  async function createPayroll(e) {
    e.preventDefault();
    const gross = payrollGross === "" ? payrollTimeSummary.reduce((sum,row)=>sum+row.grossTimePay,0) : Number(payrollGross);
    const deductions = Number(payrollDeductions);
    if (!isOwner) return;
    if (!periodStart || !periodEnd || periodEnd < periodStart) return setError("Enter a valid payroll period.");
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(deductions) || deductions < 0 || deductions > gross) return setError("Check gross pay and deductions.");
    setBusy(true); setError(""); setMessage("");
    try {
      await addDoc(payrollRef(), {
        periodStart, periodEnd, frequency:payrollLabel,
        grossPay:gross, deductions, netPay:gross-deductions,
        notes:payrollNotes.trim(), status:"Draft",
        createdAt:serverTimestamp(), createdBy:user.uid,
        updatedAt:serverTimestamp()
      });
      setPayrollGross(""); setPayrollDeductions("0"); setPayrollNotes("");
      setMessage("Draft payroll run saved for owner review.");
    } catch(err) { setError("Could not create payroll run: " + err.message); }
    finally { setBusy(false); }
  }

  async function updatePayrollStatus(run, status) {
    if (!isOwner) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await updatePayrollStatusTransaction({ db, store:STORE, runId:run.id, status, actorUid:user.uid });
      try { await recordAuditEvent(db, { module: "HR", actionCode: "hr.payroll_status_changed", targetRecordId: run.id, severity: "CRITICAL", summary: "Payroll run status changed", oldValue: { status: run.status || "Draft" }, newValue: { status }, terminalId: "Web-Admin" }); } catch (auditError) { console.error("Audit event could not be saved:", auditError); }
      setMessage(`Payroll run moved to ${status}.`);
    } catch(err) { setError("Could not update payroll status: " + err.message); }
    finally { setBusy(false); }
  }

  if (loading) return <section className="pw-workspace"><p>Loading workforce records…</p></section>;
  if (!profile?.active) return <section className="pw-workspace"><div className="pw-alert error">{error || "An active employee profile is required."}</div></section>;

  return <section className="pw-workspace">
    <div className="pw-heading">
      <div><div className="eyebrow">TEAM OPERATIONS</div><h1>People & Workforce</h1><p className="lead">{views[tab].subtitle}</p></div>
      <span className="pw-live"><RefreshCw size={15}/> Live sync</span>
    </div>
    {error && <div className="pw-alert error">{error}</div>}
    {message && <div className="pw-alert success">{message}</div>}

    {tab === "staff" && <>
      <div className="pw-summary">
        <div><Users/><span>Active staff</span><strong>{isOwner ? activeMembers.length : "—"}</strong></div>
        <div><CalendarDays/><span>Scheduled shifts</span><strong>{shifts.length}</strong></div>
        <div><Clock3/><span>My attendance events</span><strong>{myEvents.length}</strong></div>
      </div>
      {isOwner && <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><UserPlus size={18}/> Employee profile</h2><p>Create or update a profile for an existing Firebase Authentication account.</p></div></div>
        <form className="pw-form" onSubmit={addStaff}>
          <div className="pw-form-row">
            <div><label>Firebase Auth UID</label><input value={uid} onChange={e=>setUid(e.target.value)} placeholder="Existing user's Auth UID" required/></div>
            <div><label>Full name</label><input value={name} onChange={e=>setName(e.target.value)} placeholder="Employee name" required/></div>
          </div>
          <div className="pw-form-row">
            <div><label>Email</label><input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Account email" required/></div>
            <div><label>Mobile number</label><input value={mobile} onChange={e=>setMobile(e.target.value)} placeholder="Contact number"/></div>
          </div>
          <label>Home address</label><input value={address} onChange={e=>setAddress(e.target.value)} placeholder="Home address"/>
          <label>Emergency contact</label><input value={emergency} onChange={e=>setEmergency(e.target.value)} placeholder="Name and contact number"/>
          <div className="pw-form-row">
            <div><label>Hire date</label><input type="date" value={hireDate} onChange={e=>setHireDate(e.target.value)}/></div>
            <div><label>Employment status</label><select value={employmentStatus} onChange={e=>setEmploymentStatus(e.target.value)}><option>Probationary</option><option>Regular</option><option>Part-Time / Seasonal</option><option>Resigned</option><option>Terminated</option></select></div>
          </div>
          <div className="pw-form-row">
            <div><label>Branch / store</label><input value={branch} onChange={e=>setBranch(e.target.value)} placeholder="Main branch"/></div>
            <div><label>Primary access role</label><select value={role} onChange={e=>setRole(e.target.value)}><option value="cashier">Cashier</option><option value="kitchen">Kitchen</option><option value="manager">Manager</option><option value="staff">Staff</option></select></div>
          </div>
          <label>Additional job roles (comma-separated)</label><input value={roleAssignments} onChange={e=>setRoleAssignments(e.target.value)} placeholder="Cashier, Grill, Prep"/>
          <div className="pw-form-row">
            <div><label>Primary station</label><select value={station} onChange={e=>setStation(e.target.value)}><option>Front of House</option><option>Cashier</option><option>Grill</option><option>Fryer</option><option>Prep</option><option>Kitchen</option><option>Supervisor</option></select></div>
            <div><label>Pay structure</label><select value={payType} onChange={e=>setPayType(e.target.value)}><option value="hourly">Hourly</option><option value="daily">Daily</option><option value="monthly">Monthly</option></select></div>
          </div>
          <label>Base pay rate (PHP; optional)</label><input type="number" min="0" step="0.01" value={baseRate} onChange={e=>setBaseRate(e.target.value)} placeholder="Enter rate for the selected pay structure"/>
                    <div className="pw-panel-title"><div><h2>HR, statutory & payout details</h2><p>Restricted employee information. Limit access to authorized owners/managers.</p></div></div>
          <div className="pw-form-row"><div><label>Employee ID</label><input value={employeeId} onChange={e=>setEmployeeId(e.target.value)} placeholder="e.g. BL-0001"/></div><div><label>Profile photo URL</label><input type="url" value={photoUrl} onChange={e=>setPhotoUrl(e.target.value)} placeholder="HTTPS image URL"/></div></div>
          <div className="pw-form-row"><div><label>Emergency contact name</label><input value={emergencyName} onChange={e=>setEmergencyName(e.target.value)}/></div><div><label>Emergency contact mobile</label><input value={emergencyPhone} onChange={e=>setEmergencyPhone(e.target.value)}/></div></div>
          <div className="pw-form-row"><div><label>SSS number</label><input value={sss} onChange={e=>setSss(e.target.value)} autoComplete="off"/></div><div><label>PhilHealth number</label><input value={philHealth} onChange={e=>setPhilHealth(e.target.value)} autoComplete="off"/></div></div>
          <div className="pw-form-row"><div><label>Pag-IBIG number</label><input value={pagibig} onChange={e=>setPagibig(e.target.value)} autoComplete="off"/></div><div><label>TIN</label><input value={tin} onChange={e=>setTin(e.target.value)} autoComplete="off"/></div></div>
          <div className="pw-form-row"><div><label>Payout channel</label><select value={payoutMethod} onChange={e=>setPayoutMethod(e.target.value)}><option>GCash</option><option>Maya</option><option>Bank transfer</option></select></div><div><label>Account name</label><input value={payoutAccountName} onChange={e=>setPayoutAccountName(e.target.value)}/></div></div>
          <label>Bank / e-wallet account number</label><input value={payoutAccountNumber} onChange={e=>setPayoutAccountNumber(e.target.value)} autoComplete="off"/>
          <div className="pw-form-row"><div><label>Overtime multiplier</label><input type="number" min="1" step=".01" value={otMultiplier} onChange={e=>setOtMultiplier(e.target.value)}/></div><div><label>Night differential multiplier</label><input type="number" min="1" step=".01" value={nightMultiplier} onChange={e=>setNightMultiplier(e.target.value)}/></div></div>
          <div className="pw-form-row"><div><label>Rest day multiplier</label><input type="number" min="1" step=".01" value={restMultiplier} onChange={e=>setRestMultiplier(e.target.value)}/></div><div><label>Regular holiday multiplier</label><input type="number" min="1" step=".01" value={regularHolidayMultiplier} onChange={e=>setRegularHolidayMultiplier(e.target.value)}/></div></div>
          <div className="pw-form-row"><div><label>Special holiday multiplier</label><input type="number" min="1" step=".01" value={specialHolidayMultiplier} onChange={e=>setSpecialHolidayMultiplier(e.target.value)}/></div><div><label>Certified stations (comma-separated)</label><input value={stationTags} onChange={e=>setStationTags(e.target.value)} placeholder="Grill, Fryer, Prep, Cashier"/></div></div>
          <div className="pw-form-row"><div><label>Free shift meals (quantity)</label><input type="number" min="0" step="1" value={mealEntitlement} onChange={e=>setMealEntitlement(e.target.value)}/></div><div><label>Eligible shift length (hours)</label><input type="number" min="1" step=".5" value={mealShiftHours} onChange={e=>setMealShiftHours(e.target.value)}/></div></div>
          <div className="pw-form-row"><div><label>Health certificate expiry</label><input type="date" value={healthCertExpiry} onChange={e=>setHealthCertExpiry(e.target.value)}/></div><div><label>Food handler permit expiry</label><input type="date" value={foodPermitExpiry} onChange={e=>setFoodPermitExpiry(e.target.value)}/></div></div>
          <label>NBI / Police clearance expiry</label><input type="date" value={clearanceExpiry} onChange={e=>setClearanceExpiry(e.target.value)}/>
<p className="pw-hint">Sensitive government IDs and payout details are stored in the employee record. Configure strict owner-only access before entering real values; never store a PIN in this profile.</p>
          <button className="pw-primary" disabled={busy}>Save employee profile</button>
        </form>
      </section>}
      {isOwner && <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><Users size={18}/> Employee directory</h2><p>Existing employee records are retained. Profile status is shown below.</p></div></div>
        {!members.length ? <p className="pw-empty">No staff profiles found.</p> : <div className="pw-list">{members.map(m=><div className="pw-row" key={m.uid}>
          <div><strong>{m.displayName || "Unnamed employee"}</strong><small>{m.employeeId || m.uid} · {m.email} · {m.role || "staff"} · {m.branch || "Branch not set"}</small><small>{m.employmentStatus || (m.active ? "Active" : "Inactive")} · {(m.roleAssignments || []).join(", ") || "No additional roles"} · {(m.stationTags || [m.station]).filter(Boolean).join(", ") || "Station not set"}</small></div>
          <div className="pw-row-actions"><span className={`pw-status ${m.active ? "active" : "inactive"}`}>{m.active ? "Active" : "Inactive"}</span>{m.role !== "owner" && <button disabled={busy} onClick={()=>toggleStaff(m)}>{m.active ? "Deactivate" : "Reactivate"}</button>}</div>
        </div>)}</div>}
      </section>}
      {isOwner && <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><CalendarDays size={18}/> Schedule a shift</h2><p>Assign a station and optional pay rate to an employee.</p></div></div>
        <form className="pw-form" onSubmit={addShift}>
          <label>Employee</label><select value={shiftUid} onChange={e=>setShiftUid(e.target.value)} required><option value="">Select employee</option>{activeMembers.map(m=><option key={m.uid} value={m.uid}>{m.displayName || m.email}</option>)}</select>
          <div className="pw-form-row"><div><label>Date</label><input type="date" value={shiftDate} onChange={e=>setShiftDate(e.target.value)} required/></div><div><label>Station</label><select value={shiftStation} onChange={e=>setShiftStation(e.target.value)}><option>Front of House</option><option>Cashier</option><option>Grill</option><option>Fryer</option><option>Prep</option><option>Kitchen</option><option>Supervisor</option></select></div></div>
          <div className="pw-form-row"><div><label>Start</label><input type="time" value={start} onChange={e=>setStart(e.target.value)} required/></div><div><label>End</label><input type="time" value={end} onChange={e=>setEnd(e.target.value)} required/></div></div>
          <label>Hourly pay rate for this shift (optional)</label><input type="number" min="0" step="0.01" value={shiftRate} onChange={e=>setShiftRate(e.target.value)} placeholder="Uses employee base rate if blank"/>
          <label>Shift note</label><input value={shiftNote} onChange={e=>setShiftNote(e.target.value)} placeholder="Handover or coverage note"/>
          <button className="pw-primary" disabled={busy || !activeMembers.length}>Save shift</button>
        </form>
      </section>}
      <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><CalendarDays size={18}/> Weekly roster</h2><p>Seven-day view from the selected date, grouped by scheduled shift.</p></div></div>
        <label className="pw-label">Week starting</label><input className="pw-input" type="date" value={shiftDate} onChange={e=>setShiftDate(e.target.value)}/>
        <p className="pw-hint">Scheduled labor estimate: {money(scheduledCost)}. This includes only shifts with a saved pay rate; no sales forecast or labor-to-sales target is currently recorded.</p>
        {!weekShifts.length ? <p className="pw-empty">No shifts in this seven-day period.</p> : <div className="pw-list">{weekShifts.map(s=><div className="pw-row" key={s.id}><div><strong>{s.employeeName}</strong><small>{s.date} · {s.startTime}–{s.endTime} · {s.station || "Station not set"}</small></div><div><span className="pw-status active">{s.status || "scheduled"}</span><small>{Number(s.payRate)>0 ? `${money(s.payRate)}/hr` : "Rate not set"}</small></div></div>)}</div>}
      </section>
    </>}

    {tab === "attendance" && <>
      <div className="pw-summary">
        <div><Clock3/><span>Current status</span><strong>{onBreak ? "On break" : isClockedIn ? "Clocked in" : "Clocked out"}</strong></div>
        <div><ClipboardList/><span>My events</span><strong>{myEvents.length}</strong></div>
        <div><Users/><span>Staff visible</span><strong>{isOwner ? members.length : "1"}</strong></div>
      </div>
      {isOwner && <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><ClipboardList size={18}/> Attendance exceptions & review</h2><p>Flags for manager follow-up. Original punch events remain unchanged.</p></div></div>
        {members.filter(m => attendanceStates.find(s=>s.id===m.uid && ["working","break"].includes(s.status))).map(m => {
          const state = attendanceStates.find(s=>s.id===m.uid);
          const started = state?.breakStartedAt ? new Date(state.breakStartedAt) : null;
          const elapsed = started ? Math.floor((Date.now()-started.getTime())/60000) : 0;
          const over = state?.status === "break" && state?.breakKind === "unpaid_meal" && elapsed > Number(state?.breakAllowedMinutes || 60);
          return <div className="pw-row" key={m.uid}><div><strong>{m.displayName || m.email}</strong><small>{state.status === "break" ? `On ${state.breakKind === "paid_short" ? "paid short break" : "unpaid meal break"} · ${elapsed} min` : "Working"}</small></div><span className={`pw-status ${over ? "inactive" : "active"}`}>{over ? "Over-break alert" : state.status}</span></div>;
        })}
        <p className="pw-hint">Continuous-work and statutory break compliance requires manager review; this client-side view is an operational alert, not a legal compliance determination.</p>
      </section>}
      <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><Clock3 size={18}/> My time clock</h2><p>Append-only punches with server and client timestamps. Existing events cannot be edited or deleted.</p></div></div>
        <div className="pw-clock-state">{onBreak ? "Currently on break" : isClockedIn ? "Currently clocked in" : "Currently clocked out"}</div>
        <label className="pw-label">Note (optional)</label><input className="pw-input" value={attendanceNote} onChange={e=>setAttendanceNote(e.target.value)} placeholder="Add an attendance note"/>
        {isClockedIn && !onBreak && <>
          <label className="pw-label">Break type</label>
          <select className="pw-input" value={breakKind} onChange={e=>setBreakKind(e.target.value)}><option value="paid_short">Paid short break</option><option value="unpaid_meal">Unpaid meal break</option></select>
          {breakKind === "unpaid_meal" && <><label className="pw-label">Allowed meal break (minutes)</label><input className="pw-input" type="number" min="1" max="180" value={breakAllowedMinutes} onChange={e=>setBreakAllowedMinutes(e.target.value)}/></>}
        </>}
        <div className="pw-actions">
          {!isClockedIn ? <button className="pw-primary" disabled={busy} onClick={()=>attendanceEvent("clock_in")}>Clock in</button> : <>
            {!onBreak ? <button className="pw-primary" disabled={busy} onClick={()=>attendanceEvent("break_start")}>Start break</button> : <button className="pw-primary" disabled={busy} onClick={()=>attendanceEvent("break_end")}>End break</button>}
            <button className="pw-secondary" disabled={busy || onBreak} onClick={()=>attendanceEvent("clock_out")}>Clock out</button>
          </>}
        </div>
        <p className="pw-hint">Free-plan mode: punches are recorded from the signed-in app. Terminal binding, trusted PIN verification, geofence/Wi-Fi attestation, selfie verification, offline terminal sync and manager PIN overrides are not enforced. Do not treat client device labels or phone timestamps as proof of physical presence.</p>
      </section>
      <section className="pw-panel">
        <div className="pw-panel-title"><div><h2><ClipboardList size={18}/> Attendance history</h2><p>{isOwner ? "Store attendance events." : "Your attendance events."}</p></div></div>
        {!attendance.length ? <p className="pw-empty">No attendance events recorded yet.</p> : <div className="pw-list">{attendance.slice(0,100).map(a=><div className="pw-row" key={a.id}><div><strong>{a.employeeName || a.employeeUid}</strong><small>{dateTime(a.createdAt)} · Client: {a.clientTimestamp ? new Date(a.clientTimestamp).toLocaleString() : "not recorded"}{a.note ? ` · ${a.note}` : ""}{a.type === "break_start" ? ` · ${a.breakKind || "break"}` : ""}{a.type === "break_end" ? ` · ${a.breakMinutes || 0} min` : ""}{a.lateMinutes ? ` · ${a.lateMinutes} min late` : ""}</small></div><span className={`pw-status ${a.type === "clock_out" ? "inactive" : "active"}`}>{(a.type || "event").replaceAll("_"," ")}</span></div>)}</div>}
      </section>
    </>}
    {tab === "payroll" && <>
      {!isOwner ? <section className="pw-panel"><h2>Payroll access restricted</h2><p className="pw-hint">Payroll runs and pay details are visible to the store owner only. Contact the owner for your payslip.</p></section> : <>
        <div className="pw-summary">
          <div><Wallet/><span>Payroll runs</span><strong>{payroll.length}</strong></div>
          <div><ClipboardList/><span>Draft / review</span><strong>{payroll.filter(p=>["Draft","Review Exceptions"].includes(p.status)).length}</strong></div>
          <div><Users/><span>Active employees</span><strong>{activeMembers.length}</strong></div>
        </div>
        <section className="pw-panel">
          <div className="pw-panel-title"><div><h2><ClipboardList size={18}/> Attendance timesheet approvals</h2><p>Server-created punch times are grouped by employee and day. Unpaid meal breaks are excluded; approve each day before its hours enter payroll.</p></div></div>
          {!payrollTimecards.length ? <p className="pw-empty">No completed punch sessions in this period.</p> : <div className="pw-list">{payrollTimecards.map(row=><div className="pw-row" key={row.employeeUid + "_" + row.date}>
            <div><strong>{row.employee?.displayName || row.employee?.email || row.employeeUid} · {row.date}</strong><small>{row.hours.toFixed(2)} hrs · {row.regularHours.toFixed(2)} regular · {row.overtimeHours.toFixed(2)} OT · {row.unapprovedOvertimeHours.toFixed(2)} OT not approved</small></div>
            <div className="pw-payroll-actions"><span className={"pw-status " + (row.reviewStatus === "Approved" ? "active" : "inactive")}>{row.reviewStatus}</span><button className="pw-secondary" disabled={busy || row.reviewStatus === "Approved"} onClick={()=>reviewTimecard(row,false)}>Approve hours only</button>{row.overtimeHours > 0 && <button className="pw-primary" disabled={busy || row.reviewStatus === "Approved"} onClick={()=>reviewTimecard(row,true)}>Approve hours + OT</button>}</div>
          </div>)}</div>}
          <p className="pw-hint">Open or unmatched punches are excluded. Manager approval is stored separately from immutable punches. This is a review aid, not tamper-proof attendance verification.</p>
          <h3>Approved timecard summary</h3>
          {!payrollTimeSummary.length ? <p className="pw-empty">No approved timecards yet.</p> : <div className="pw-list">{payrollTimeSummary.map(row=><div className="pw-row" key={row.employeeUid}><div><strong>{row.employeeName}</strong><small>{row.regularHours.toFixed(2)} regular hrs · {row.approvedOvertimeHours.toFixed(2)} approved OT hrs · {row.unapprovedOvertimeHours.toFixed(2)} unapproved OT hrs</small></div><strong>{money(row.grossTimePay)}</strong></div>)}</div>}
        </section>
        <section className="pw-panel">
          <div className="pw-panel-title"><div><h2><Wallet size={18}/> Create payroll run</h2><p>Approved timecards calculate regular pay and approved OT; add any separately reviewed earnings or deductions as needed.</p></div></div>
          <form className="pw-form" onSubmit={createPayroll}>
            <div className="pw-form-row"><div><label>Period start</label><input type="date" value={periodStart} onChange={e=>setPeriodStart(e.target.value)} required/></div><div><label>Period end</label><input type="date" value={periodEnd} onChange={e=>setPeriodEnd(e.target.value)} required/></div></div>
            <label>Pay frequency</label><select value={payrollLabel} onChange={e=>setPayrollLabel(e.target.value)}><option>Weekly</option><option>Semi-monthly</option><option>Monthly</option></select>
            <div className="pw-form-row"><div><label>Gross pay (PHP)</label><input type="number" min="0" step="0.01" value={payrollGross} onChange={e=>setPayrollGross(e.target.value)} placeholder={payrollTimeSummary.length ? payrollTimeSummary.reduce((sum,row)=>sum+row.grossTimePay,0).toFixed(2) + " calculated from approved timecards" : "Enter reviewed gross pay"} required/></div><div><label>Total deductions (PHP)</label><input type="number" min="0" step="0.01" value={payrollDeductions} onChange={e=>setPayrollDeductions(e.target.value)} required/></div></div>
            <label>Notes / reconciliation details</label><textarea rows="2" value={payrollNotes} onChange={e=>setPayrollNotes(e.target.value)} placeholder="Record the basis of the reviewed totals"/>
            <p className="pw-hint">If gross is left blank, the draft uses approved regular hours plus approved OT from the timecard summary. Statutory contributions, withholding tax, night differential, holiday premiums, tips, allowances and final payslip calculations are not yet automated.</p>
            <button className="pw-primary" disabled={busy}>Save draft payroll run</button>
          </form>
        </section>
        <section className="pw-panel">
          <div className="pw-panel-title"><div><h2><ClipboardList size={18}/> Payroll register</h2><p>Owner-only payroll records and review status.</p></div></div>
          {!payroll.length ? <p className="pw-empty">No payroll runs saved.</p> : <div className="pw-list">{payroll.map(run=><div className="pw-row" key={run.id}>
            <div><strong>{run.frequency || "Payroll"} · {run.periodStart} to {run.periodEnd}</strong><small>Gross {money(run.grossPay)} · Deductions {money(run.deductions)} · Net {money(run.netPay)}</small><small>{run.notes || "No notes"}</small></div>
            <div className="pw-payroll-actions"><span className="pw-status active">{run.status || "Draft"}</span><select aria-label="Payroll status" value={run.status || "Draft"} disabled={busy} onChange={e=>updatePayrollStatus(run,e.target.value)}>
              {Array.from(new Set([run.status || "Draft",...(payrollTransitions[run.status || "Draft"] || [])])).map(status=><option key={status} value={status}>{status}</option>)}
            </select></div>
          </div>)}</div>}
        </section>
      </>}
    </>}
    <p className="pw-hint">Protected payroll records are owner-only. Sensitive government identifiers, payout credentials, PIN/RFID credentials and medical documents are intentionally not collected in this module.</p>
  </section>;
}
