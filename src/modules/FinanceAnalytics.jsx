import React, { useEffect, useMemo, useState } from "react";
import {
  addDoc, collection, doc, onSnapshot, serverTimestamp, Timestamp
} from "firebase/firestore";
import {
  openCashDrawerTransaction, closeCashDrawerTransaction, normalizeDrawerName,
  recordCashMovement, createXReading
} from "../services/financeTransactions";
import { auth, db } from "../firebase";
import { recordAuditEvent } from "../services/auditLog";
import SupplierPayables from "./SupplierPayables";
import FinanceReports from "./FinanceReports";
import AccountingTax from "./AccountingTax";
import {
  Activity, ArrowDownRight, ArrowUpRight, CalendarDays,
  ClipboardList, FileText, Plus, Receipt, RefreshCw, Wallet
} from "lucide-react";

const STORE = "burgr-labb";
const DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const money = n => "₱" + Number(n || 0).toLocaleString("en-PH", {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});
const asDate = v => v?.toDate ? v.toDate() : v instanceof Date ? v : null;
const dateLabel = v => {
  const d = asDate(v);
  return d ? d.toLocaleDateString("en-PH", {year:"numeric",month:"short",day:"numeric"}) : "Date unavailable";
};
const localDate = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
};
function CountFields({value, onChange, prefix}) {
  return <div className="fa-denoms">
    {DENOMS.map(d => <label key={d}>
      <span>₱{d.toLocaleString("en-PH")}</span>
      <input type="number" min="0" step="1" value={value[d] ?? ""}
        placeholder="0" onChange={e => onChange({...value,[d]:e.target.value})}/>
    </label>)}
  </div>;
}
const countTotal = counts => DENOMS.reduce((sum,d) => sum + d * Math.max(0,Number(counts[d]) || 0),0);

export default function FinanceAnalytics({initialTab = "cash"}) {
  const [tab,setTab] = useState(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const [sales,setSales] = useState([]);
  const [ledgerTransactions,setLedgerTransactions] = useState([]);
  const [ledgerAdjustments,setLedgerAdjustments] = useState([]);
  const [expenses,setExpenses] = useState([]);
  const [sessions,setSessions] = useState([]);
  const [movements,setMovements] = useState([]);
  const [readings,setReadings] = useState([]);
  const [safeBalance,setSafeBalance] = useState(0);
  const [movementType,setMovementType] = useState("pay_in");
  const [movementAmount,setMovementAmount] = useState("");
  const [movementReason,setMovementReason] = useState("");
  const [movementCategory,setMovementCategory] = useState("");
  const [movementReceipt,setMovementReceipt] = useState("");
  const [orders,setOrders] = useState([]);
  const [bills,setBills] = useState([]);
  const [payments,setPayments] = useState([]);
  const [inventory,setInventory] = useState([]);
  const [reportAccess,setReportAccess] = useState({purchasing:false,inventory:false});
  const [range,setRange] = useState("today");
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);
  const [financeAccess,setFinanceAccess] = useState({ready:false,read:false,write:false});

  const [drawerName,setDrawerName] = useState("Main Drawer");
  const [cashierName,setCashierName] = useState("");
  const [openingCounts,setOpeningCounts] = useState({});
  const [closingCounts,setClosingCounts] = useState({});

  const [description,setDescription] = useState("");
  const [category,setCategory] = useState("Operating expense");
  const [amount,setAmount] = useState("");
  const [expenseDate,setExpenseDate] = useState(localDate);
  const [expenseDueDate,setExpenseDueDate] = useState("");
  const [expenseFunding,setExpenseFunding] = useState("back_office_safe");
  const [expenseReceipt,setExpenseReceipt] = useState("");
  const [expenseTaxStatus,setExpenseTaxStatus] = useState("non_vat");
  const [expenseInputVat,setExpenseInputVat] = useState("");
  const [expenseEwt,setExpenseEwt] = useState("");
  const [expenseVendor,setExpenseVendor] = useState("");
  const [expenseReference,setExpenseReference] = useState("");
  const [expenseRecurring,setExpenseRecurring] = useState(false);

  useEffect(() => setTab(initialTab),[initialTab]);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) {
      setFinanceAccess({ready:true,read:false,write:false});
      setLoading(false);
      setError("Please sign in again.");
      return;
    }

    let dataStops = [];
    const stopMember = onSnapshot(
      doc(db,"stores",STORE,"members",user.uid),
      snap => {
        dataStops.forEach(stop => stop());
        dataStops = [];
        const member = snap.exists() ? snap.data() : null;
        const active = member?.active === true;
        const owner = active && member?.role === "owner";
        const permissions = member?.permissions || {};
        const canRead = owner || (active && permissions.finance?.read === true);
        const canWrite = owner || (active && permissions.finance?.write === true);
        setFinanceAccess({ready:true,read:canRead,write:canWrite});

        if (!canRead) {
          setSales([]); setExpenses([]); setSessions([]); setOrders([]);
          setBills([]); setPayments([]); setInventory([]);
          setReportAccess({purchasing:false,inventory:false});
          setLoading(false);
          setError("You do not have permission to view Finance.");
          return;
        }

        setError("");
        setLoading(true);
        const watch = (path,setter,label) => {
          dataStops.push(onSnapshot(collection(db,...path), snap => {
            setter(snap.docs.map(d => ({id:d.id,...d.data()})));
            setLoading(false);
          }, err => {
            setLoading(false);
            setError(label + ": " + err.message);
          }));
        };
        if (owner || permissions.sales?.read === true)
          watch(["stores",STORE,"sales"],setSales,"Sales data");
        else setSales([]);
        watch(["stores",STORE,"finance","salesLedger","records"],setLedgerTransactions,"Sales ledger data");
        watch(["stores",STORE,"finance","salesLedger","adjustments"],setLedgerAdjustments,"Sales ledger adjustments");
        watch(["stores",STORE,"finance","expenses","records"],setExpenses,"Expense data");
        watch(["stores",STORE,"finance","cashSessions","records"],setSessions,"Cash session data");
        watch(["stores",STORE,"finance","cashMovements","records"],setMovements,"Cash movement data");
        watch(["stores",STORE,"finance","cashReadings","records"],setReadings,"Cash reading data");
        dataStops.push(onSnapshot(doc(db,"stores",STORE,"finance","safeBalance"),snap => setSafeBalance(Number(snap.data()?.balance)||0),err => setError("Safe balance: "+err.message)));
        const canPurchasing = owner || permissions.purchasing?.read === true;
        const canInventory = owner || permissions.inventory?.read === true;
        setReportAccess({purchasing:canPurchasing,inventory:canInventory});
        if (canPurchasing) {
          watch(["stores",STORE,"purchasing","orders","records"],setOrders,"Purchase order data");
          watch(["stores",STORE,"purchasing","bills","records"],setBills,"Supplier bill data");
          watch(["stores",STORE,"purchasing","payments","records"],setPayments,"Supplier payment data");
        } else { setOrders([]); setBills([]); setPayments([]); }
        if (canInventory) watch(["stores",STORE,"inventory"],setInventory,"Inventory report data");
        else setInventory([]);
      },
      err => {
        setFinanceAccess({ready:true,read:false,write:false});
        setLoading(false);
        setError("Could not verify Finance access: " + err.message);
      }
    );
    return () => {
      stopMember();
      dataStops.forEach(stop => stop());
    };
  },[]);

  const summary = useMemo(() => {
    const now = new Date();
    let start = null;
    if (range === "today") {
      start = new Date(now); start.setHours(0,0,0,0);
    } else if (range === "7" || range === "30") {
      start = new Date(now); start.setHours(0,0,0,0);
      start.setDate(start.getDate() - Number(range) + 1);
    }
    const inside = v => {
      const d = asDate(v);
      return !!d && (!start || d >= start) && d <= now;
    };
    const completed = sales.filter(o => o.status === "completed" && inside(o.completedAt || o.createdAt));
    const costs = expenses.filter(e => inside(e.incurredAt || e.createdAt));
    const revenue = completed.reduce((n,o) => n + Math.max(0,Number(o.total)||0),0);
    const expenseTotal = costs.reduce((n,e) => n + Math.max(0,Number(e.amount)||0),0);
    return {completed,costs,revenue,expenseTotal,difference:revenue-expenseTotal};
  },[sales,expenses,range]);

  const activeSession = sessions
    .filter(s => s.status === "open" &&
      normalizeDrawerName(s.drawerName) === normalizeDrawerName(drawerName))
    .sort((a,b) => (asDate(b.startedAt)?.getTime()||0)-(asDate(a.startedAt)?.getTime()||0))[0];

  async function openDrawer(e) {
    e.preventDefault();
    if (!financeAccess.write) return setError('Finance write permission is required to open a drawer.'); setError(""); setMessage("");
    if (!drawerName.trim() || !cashierName.trim()) return setError("Enter the drawer and cashier name.");
    if (!auth.currentUser) return setError("Your session has expired. Sign in again.");
    setBusy(true);
    try {
      await openCashDrawerTransaction({
        db, store: STORE, drawerName, cashierName, openingCounts,
        openingFloat: countTotal(openingCounts), actorUid: auth.currentUser.uid,
        terminalId: "main-register", businessDate: localDate()
      });
      setOpeningCounts({});
      setMessage("Cash drawer session opened and recorded.");
    } catch(err) { setError("Could not open cash session: "+err.message); }
    finally { setBusy(false); }
  }

  async function closeDrawer(e) {
    e.preventDefault();
    if (!financeAccess.write) return setError('Finance write permission is required to close a drawer.'); setError(""); setMessage("");
    if (!activeSession) return setError("There is no open drawer session.");
    if (!auth.currentUser) return setError("Your session has expired. Sign in again.");
    setBusy(true);
    try {
      await closeCashDrawerTransaction({
        db, store: STORE, sessionId: activeSession.id, drawerName,
        closingCounts, closingFloat: countTotal(closingCounts),
        actorUid: auth.currentUser.uid, terminalId: activeSession.terminalId || "default"
      });
      setClosingCounts({});
      setMessage("Cash drawer closing count recorded.");
    } catch(err) { setError("Could not close cash session: "+err.message); }
    finally { setBusy(false); }
  }

  async function recordMovement(e) {
    e.preventDefault();
    if (!financeAccess.write) return setError("Finance write permission is required.");
    if (!activeSession) return setError("Open a cashier shift before recording drawer movements.");
    if (!auth.currentUser) return setError("Your session has expired. Sign in again.");
    const value=Number(movementAmount);
    if (!Number.isFinite(value) || (movementType!=="no_sale" && value<=0)) return setError("Enter a valid movement amount.");
    setBusy(true); setError(""); setMessage("");
    try {
      await recordCashMovement({db,store:STORE,shiftId:activeSession.id,type:movementType,amount:value,reason:movementReason,category:movementCategory,receiptUrl:movementReceipt,actorUid:auth.currentUser.uid,terminalId:activeSession.terminalId||"default",businessDate:activeSession.businessDate});
      try { await recordAuditEvent(db, { module: "CASH", actionCode: movementType === "no_sale" ? "cash.open_no_sale_drawer" : "cash.record_movement", targetRecordId: activeSession.id, severity: movementType === "no_sale" ? "WARNING" : "INFO", summary: movementType === "no_sale" ? "No-sale drawer open recorded" : "Cash movement recorded", newValue: { amount: value, category: movementCategory, receiptUrl: movementReceipt || null }, reasonCode: movementType, freeTextNote: movementReason, terminalId: activeSession.terminalId || "Counter-POS-1", businessDate: activeSession.businessDate }); } catch (auditError) { console.error("Audit event could not be saved:", auditError); }
      setMovementAmount(""); setMovementReason(""); setMovementCategory(""); setMovementReceipt("");
      setMessage("Drawer movement recorded with an audit entry.");
    } catch(err) { setError("Could not record drawer movement: "+err.message); }
    finally { setBusy(false); }
  }

  async function makeXReading() {
    if (!activeSession || !auth.currentUser) return setError("An active cashier shift is required.");
    setBusy(true); setError(""); setMessage("");
    try {
      await createXReading({db,store:STORE,shiftId:activeSession.id,actorUid:auth.currentUser.uid,terminalId:activeSession.terminalId||"default"});
      try { await recordAuditEvent(db, { module: "CASH", actionCode: "cash.x_reading_created", targetRecordId: activeSession.id, severity: "INFO", summary: "X-Reading created", terminalId: activeSession.terminalId || "Counter-POS-1" }); } catch (auditError) { console.error("Audit event could not be saved:", auditError); }
      setMessage("Non-resetting X-Reading created.");
    } catch(err) { setError("Could not create X-Reading: "+err.message); }
    finally { setBusy(false); }
  }

  async function saveExpense(e) {
    e.preventDefault();
    if (!financeAccess.write) return setError('Finance write permission is required to record an expense.'); setError(""); setMessage("");
    const value = Number(amount);
    if (!description.trim()) return setError("Enter an expense description.");
    if (!Number.isFinite(value) || value <= 0) return setError("Enter an amount greater than zero.");
    if (!expenseDate) return setError("Choose the expense date.");
    if (!auth.currentUser) return setError("Your session has expired. Sign in again.");
    setBusy(true);
    try {
      const owner = financeAccess.write && (await (async()=> {
        const member = await import("firebase/firestore").then(({getDoc})=>getDoc(doc(db,"stores",STORE,"members",auth.currentUser.uid)));
        return member.exists() && member.data().role === "owner";
      })());
      if (value >= 500 && !owner) return setError("Expenses of ₱500 or more require Owner approval. Save this expense after an Owner reviews it.");
      if (expenseFunding === "register_cash_drawer") return setError("Register cash drawer expenses must be posted through Cash Management as a petty-cash payout so the active shift balance stays reconciled.");
      if (expenseTaxStatus === "vat_registered" && expenseInputVat !== "" && Number(expenseInputVat) < 0) return setError("Input VAT cannot be negative.");
      if (expenseEwt !== "" && (Number(expenseEwt) < 0 || Number(expenseEwt) > value)) return setError("Withholding tax must be between zero and the expense amount.");
      await addDoc(collection(db,"stores",STORE,"finance","expenses","records"),{
        description:description.trim(),category,accountCode:category,
        amount:value,expenseDate,incurredAt:Timestamp.fromDate(new Date(expenseDate+"T12:00:00")),
        dueDate:expenseDueDate||null,fundingSource:expenseFunding,
        receiptUrl:expenseReceipt.trim()||null,supplierName:expenseVendor.trim()||null,
        supplierReference:expenseReference.trim()||null,
        supplierTaxStatus:expenseTaxStatus,
        inputVat:expenseTaxStatus==="vat_registered"?Number(expenseInputVat||0):0,
        ewtAmount:Number(expenseEwt||0),recurringTemplate:expenseRecurring,
        approvalStatus:"approved",approvedBy:auth.currentUser.uid,approvedAt:serverTimestamp(),
        createdAt:serverTimestamp(),createdBy:auth.currentUser.uid,
        audit:{created_by:auth.currentUser.uid,approved_by:auth.currentUser.uid,created_at:serverTimestamp()}
      });
      setDescription(""); setAmount(""); setExpenseReceipt(""); setExpenseVendor(""); setExpenseReference("");
      setExpenseDueDate(""); setExpenseInputVat(""); setExpenseEwt(""); setExpenseRecurring(false);
      setMessage("Expense recorded with supporting details and audit metadata.");
    } catch(err) { setError("Could not save expense: "+err.message); }
    finally { setBusy(false); }
  }

  const period = range==="today" ? "Today" : range==="7" ? "Last 7 days" : range==="30" ? "Last 30 days" : "All recorded dates";
  const salesSorted = [...summary.completed].sort((a,b) =>
    (asDate(b.completedAt||b.createdAt)?.getTime()||0)-(asDate(a.completedAt||a.createdAt)?.getTime()||0));
  const expensesSorted = [...summary.costs].sort((a,b) =>
    (asDate(b.incurredAt||b.createdAt)?.getTime()||0)-(asDate(a.incurredAt||a.createdAt)?.getTime()||0));

  const topItems = useMemo(() => {
    const map = {};
    summary.completed.forEach(order => (order.items||[]).forEach(item => {
      const name = item.name || item.productName || "Unidentified item";
      const qty = Number(item.quantity)||0;
      const revenue = qty * (Number(item.price)||0);
      map[name] = map[name] || {name,qty:0,revenue:0};
      map[name].qty += qty; map[name].revenue += revenue;
    }));
    return Object.values(map).sort((a,b)=>b.revenue-a.revenue).slice(0,8);
  },[summary.completed]);

  if (!financeAccess.ready) return <section className="fa-workspace"><p className="fa-empty">Checking Finance access…</p></section>;
  if (!financeAccess.read) return <section className="fa-workspace"><div className="fa-alert error">{error || "Finance access is restricted."}</div></section>;

  return <section className="fa-workspace">
    <div className="fa-heading">
      <div><div className="eyebrow">FINANCIAL OPERATIONS</div><h1>Finance & Analytics</h1>
        <p className="lead">Cash operations, sales records, expenses and business reporting.</p></div>
      <span className="fa-live"><RefreshCw size={15}/> Live data</span>
    </div>

    {error && <div className="fa-alert error">{error}</div>}
    {message && <div className="fa-alert success">{message}</div>}
    {loading && <p className="fa-empty">Loading finance records…</p>}

    {tab==="cash" && <div className="fa-grid">
      <section className="fa-panel">
        <div className="fa-panel-title"><div><h2><Wallet size={18}/> {activeSession?"Active drawer session":"Open a drawer session"}</h2>
          <p>{activeSession ? activeSession.drawerName+" · "+activeSession.cashierName : "Record the opening cash float before a shift."}</p></div></div>
        <label>Drawer name</label><input value={drawerName} onChange={e=>setDrawerName(e.target.value)} required/>
        {activeSession ? <div className="fa-session-summary">
          <strong>Opening float: {money(activeSession.openingFloat)}</strong>
          <small>Started {dateLabel(activeSession.startedAt)} · Terminal {activeSession.terminalId||"default"}</small>
          <div className="fa-metrics">
            <article className="fa-metric"><span>Cash sales</span><strong>{money(activeSession.cashSales)}</strong></article>
            <article className="fa-metric"><span>Pay-ins</span><strong>{money(activeSession.payIns)}</strong></article>
            <article className="fa-metric"><span>Safe drops</span><strong>{money(activeSession.cashDrops)}</strong></article>
            <article className="fa-metric"><span>Payouts</span><strong>{money(activeSession.payouts)}</strong></article>
          </div>
          <button type="button" className="fa-secondary" onClick={makeXReading} disabled={busy||!financeAccess.write}>Create X-Reading</button>
          <form className="fa-form" onSubmit={recordMovement}>
            <h3>Drawer movement</h3>
            <label>Movement type</label><select value={movementType} onChange={e=>setMovementType(e.target.value)}>
              <option value="pay_in">Pay-in</option><option value="safe_drop">Safe drop</option><option value="payout">Payout</option><option value="no_sale">No-sale drawer open</option>
            </select>
            <label>Amount (₱)</label><input type="number" min="0" step="0.01" value={movementAmount} onChange={e=>setMovementAmount(e.target.value)} placeholder="0.00"/>
            {movementType==="payout" && <><label>Payout category / account</label><input value={movementCategory} onChange={e=>setMovementCategory(e.target.value)} placeholder="Petty cash category"/></>}
            <label>Reason</label><input value={movementReason} onChange={e=>setMovementReason(e.target.value)} required maxLength={180}/>
            {movementType==="payout" && <><label>Receipt image URL</label><input value={movementReceipt} onChange={e=>setMovementReceipt(e.target.value)} placeholder="Receipt upload integration pending"/></>}
            <button className="fa-primary" disabled={busy||!financeAccess.write}>{busy?"Saving…":"Record movement"}</button>
          </form>
          <form className="fa-form" onSubmit={closeDrawer}>
            <h3>Blind shift close</h3><p>Count the drawer before expected cash and variance are disclosed.</p>
            <label>Closing bill and coin count</label><CountFields value={closingCounts} onChange={setClosingCounts}/>
            <strong>Counted cash: {money(countTotal(closingCounts))}</strong>
            <button className="fa-primary" disabled={busy||!financeAccess.write}>{busy?"Saving…":"Submit count and close shift"}</button>
          </form>
        </div> : <form className="fa-form" onSubmit={openDrawer}>
          <label>Cashier name</label><input value={cashierName} onChange={e=>setCashierName(e.target.value)} required/>
          <label>Opening bill and coin count</label><CountFields value={openingCounts} onChange={setOpeningCounts}/>
          <strong>Opening float: {money(countTotal(openingCounts))}</strong>
          <button className="fa-primary" disabled={busy||!financeAccess.write}>{busy?"Saving…":"Open cashier shift"}</button>
        </form>}
      </section>
      <section className="fa-panel">
        <div className="fa-panel-title"><div><h2><ClipboardList size={18}/> Cash controls & history</h2><p>Recorded shift, movement and reading history.</p></div></div>
        <div className="fa-session-summary"><strong>Safe balance: {money(safeBalance)}</strong><small>Cash retained in safe until bank deposit is recorded.</small></div>
        {!sessions.length?<p className="fa-empty">No drawer sessions recorded yet.</p>:<div className="fa-record-list">{[...sessions].sort((a,b)=>(asDate(b.startedAt)?.getTime()||0)-(asDate(a.startedAt)?.getTime()||0)).slice(0,12).map(s=><div className="fa-record" key={s.id}><div><strong>{s.drawerName||"Drawer"} · {s.cashierName||"Cashier"}</strong><small>{s.status==="open"?"Open":"Closed"} · {dateLabel(s.startedAt)}{s.cashVariance!==undefined?" · Variance "+money(s.cashVariance):""}</small></div><b>{money(s.openingFloat)}{s.status==="closed"?" / "+money(s.actualCash):""}</b></div>)}</div>}
        <h3>Recent movements</h3>{!movements.length?<p className="fa-empty">No cash movements recorded.</p>:<div className="fa-record-list">{[...movements].sort((a,b)=>(asDate(b.createdAt)?.getTime()||0)-(asDate(a.createdAt)?.getTime()||0)).slice(0,10).map(m=><div className="fa-record" key={m.id}><div><strong>{String(m.type||"movement").replaceAll("_"," ")}</strong><small>{m.reason||m.category||"—"} · {dateLabel(m.createdAt)}</small></div><b>{money(m.amount||m.cashTendered)}</b></div>)}</div>}
        <h3>Recent X / Z readings</h3>{!readings.length?<p className="fa-empty">No readings recorded.</p>:<div className="fa-record-list">{[...readings].sort((a,b)=>(asDate(b.createdAt)?.getTime()||0)-(asDate(a.createdAt)?.getTime()||0)).slice(0,8).map(r=><div className="fa-record" key={r.id}><div><strong>{r.zLabel||r.readingType+"-Reading"}</strong><small>{r.businessDate||"Business date unavailable"} · {dateLabel(r.createdAt)}</small></div><b>{r.expectedDrawerCash!==undefined?money(r.expectedDrawerCash):"Z issued"}</b></div>)}</div>}
      </section>
      <p className="fa-disclaimer">Manager PIN verification, receipt file upload, drawer threshold alerts, deposit-slip capture and full Z-reading reconciliation remain in progress. Payouts ≥ ₱500 and no-sale events require manager approval.</p>
    </div>}
    
    {tab==="ledger" && <>
      <div className="fa-toolbar"><label>Reporting period</label><select value={range} onChange={e=>setRange(e.target.value)}>
        <option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="all">All recorded dates</option>
      </select><span>{period}</span></div>
      {(() => {
        const now = new Date();
        const start = range==="today" ? new Date(now.getFullYear(),now.getMonth(),now.getDate())
          : range==="7" || range==="30" ? new Date(now.getFullYear(),now.getMonth(),now.getDate()-Number(range)+1) : null;
        const inPeriod = row => { const d=asDate(row.paidAt||row.createdAt); return !!d && (!start||d>=start) && d<=now; };
        const rows=ledgerTransactions.filter(inPeriod).sort((a,b)=>(asDate(b.paidAt)?.getTime()||0)-(asDate(a.paidAt)?.getTime()||0));
        const corrections=ledgerAdjustments.filter(inPeriod);
        const gross=rows.reduce((n,x)=>n+Number(x.grossSales||0),0);
        const discounts=rows.reduce((n,x)=>n+Number(x.promoDiscount||0)+Number(x.statutoryDiscount||0),0);
        const refunds=corrections.filter(x=>x.type==="refund"||x.type==="void"||x.type==="credit_memo").reduce((n,x)=>n+Number(x.amount||0),0);
        const net=rows.reduce((n,x)=>n+Number(x.netSales||0),0)-refunds;
        const cogsComplete=rows.length>0 && rows.every(x=>x.cogsComplete===true);
        const cogs=rows.reduce((n,x)=>n+Number(x.totalCogs||0),0);
        const profit=net-cogs;
        return <>
          <div className="fa-metrics">
            <article className="fa-metric"><span>Gross sales</span><strong>{money(gross)}</strong></article>
            <article className="fa-metric"><span>Discounts</span><strong>{money(discounts)}</strong></article>
            <article className="fa-metric"><span>Refunds / corrections</span><strong>{money(refunds)}</strong></article>
            <article className="fa-metric"><span>Net sales</span><strong>{money(net)}</strong></article>
            <article className="fa-metric"><span>Total COGS</span><strong>{cogsComplete?money(cogs):"Incomplete"}</strong><small>{cogsComplete?"Recipe cost snapshots complete":"Missing item cost snapshots"}</small></article>
            <article className="fa-metric"><span>Gross profit</span><strong>{cogsComplete?money(profit):"Unavailable"}</strong><small>{cogsComplete&&net>0?(profit/net*100).toFixed(1)+"% margin":"Requires complete COGS"}</small></article>
            <article className="fa-metric"><span>Order count</span><strong>{rows.length}</strong></article>
            <article className="fa-metric"><span>Average order value</span><strong>{money(rows.length?net/rows.length:0)}</strong></article>
          </div>
          <section className="fa-panel fa-sales-panel"><div className="fa-panel-title"><div><h2><Receipt size={18}/> Immutable settled-sales ledger</h2><p>Only posted financial transactions appear here. Kitchen completion alone is not payment.</p></div></div>
            {!rows.length?<p className="fa-empty">No settled ledger transactions for this period. Existing POS orders are not backfilled as paid transactions.</p>:<div className="fa-record-list">
              {rows.map(o=><div className="fa-record" key={o.id}><div><strong>{o.ledgerDocumentNumber||o.transactionId}</strong>
                <small>{o.channel||"POS"} · Paid {dateLabel(o.paidAt)} · {o.tenders?.map(t=>t.type).join(" + ")||"Tender unavailable"} · {(o.lines||[]).length} lines</small></div><b>{money(o.netSales)}</b></div>)}
            </div>}
          </section>
          <section className="fa-panel"><div className="fa-panel-title"><div><h2>Linked voids, refunds & credit memos</h2><p>Append-only adjustments; original transactions remain unchanged.</p></div></div>
            {!corrections.length?<p className="fa-empty">No ledger corrections in this period.</p>:<div className="fa-record-list">{corrections.map(x=><div className="fa-record" key={x.id}><div><strong>{String(x.type||"adjustment").replaceAll("_"," ")} · {x.originalDocumentNumber||x.transactionId}</strong><small>{x.reason||"No reason"} · {dateLabel(x.createdAt)}</small></div><b>{money(x.amount)}</b></div>)}</div>}
          </section>
        </>;
      })()}
      <p className="fa-disclaimer">This ledger is the first settlement layer. Tax buckets, statutory discount identity evidence, official BIR document authorization, cashier/channel/category filters and accounting exports are not yet enabled. Do not use this screen as a BIR-certified report.</p>
    </>}

    {tab==="payables" && <div className="fa-grid">
      <section className="fa-panel"><div className="fa-panel-title"><div><h2><Plus size={18}/> Record an expense</h2><p>Enter an actual business expense.</p></div></div>
        <form className="fa-form" onSubmit={saveExpense}>
          <label>Description</label><input value={description} onChange={e=>setDescription(e.target.value)} placeholder="What was paid for?" maxLength={120}/>
          <div className="fa-form-row"><div><label>Category</label><select value={category} onChange={e=>setCategory(e.target.value)}>
            {["Operating expense","Rent","Utilities","LPG / fuel","Internet","Payroll","Marketing","Repairs & maintenance","Permits & licenses","Packaging & supplies","Delivery & transport","Other"].map(v=><option key={v}>{v}</option>)}
          </select></div><div><label>Amount (₱)</label><input type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="0.00"/></div></div>
          <label>Expense / recognition date</label><input type="date" value={expenseDate} onChange={e=>setExpenseDate(e.target.value)}/>
          <div className="fa-form-row"><div><label>Payment / funding source</label><select value={expenseFunding} onChange={e=>setExpenseFunding(e.target.value)}>
            <option value="back_office_safe">Back-office safe / petty cash</option>
            <option value="business_bank">Business bank account</option>
            <option value="gcash">Business GCash</option><option value="maya">Business Maya</option>
            <option value="corporate_card">Corporate card</option><option value="owner_reimbursable">Owner personal pocket (Due to Owner)</option>
          </select></div><div><label>Bill due date (optional)</label><input type="date" value={expenseDueDate} onChange={e=>setExpenseDueDate(e.target.value)}/></div></div>
          <div className="fa-form-row"><div><label>Supplier / payee</label><input value={expenseVendor} onChange={e=>setExpenseVendor(e.target.value)} placeholder="Payee name"/></div>
          <div><label>OR / invoice / bill reference</label><input value={expenseReference} onChange={e=>setExpenseReference(e.target.value)} placeholder="Document number"/></div></div>
          <label>Receipt / bill image URL</label><input type="url" value={expenseReceipt} onChange={e=>setExpenseReceipt(e.target.value)} placeholder="Paste secure document URL (upload integration pending)"/>
          <div className="fa-form-row"><div><label>Supplier tax registration</label><select value={expenseTaxStatus} onChange={e=>setExpenseTaxStatus(e.target.value)}><option value="non_vat">Non-VAT</option><option value="vat_registered">VAT-registered</option></select></div>
          <div><label>Input VAT (₱, if supported by receipt)</label><input type="number" min="0" step="0.01" value={expenseInputVat} onChange={e=>setExpenseInputVat(e.target.value)} disabled={expenseTaxStatus!=="vat_registered"}/></div></div>
          <div className="fa-form-row"><div><label>Expanded withholding tax (₱)</label><input type="number" min="0" step="0.01" value={expenseEwt} onChange={e=>setExpenseEwt(e.target.value)}/></div>
          <div><label>Recurring bill template</label><select value={expenseRecurring?"yes":"no"} onChange={e=>setExpenseRecurring(e.target.value==="yes")}><option value="no">One-time expense</option><option value="yes">Mark as recurring template</option></select></div></div>
          <p className="fa-disclaimer">Expenses of ₱500 or more require Owner approval. Register-drawer payouts must be recorded in Cash Management to preserve shift reconciliation. Receipt URL is a reference only; direct photo upload and automated reminders are not enabled yet.</p>
          <button className="fa-primary" disabled={busy || !financeAccess.write}>{busy?"Saving…":"Save expense"}</button>
        </form>
      </section>
      <section className="fa-panel"><div className="fa-panel-title"><div><h2><Receipt size={18}/> Expense ledger</h2><p>{period} · Actual entries</p></div></div>
        {!expensesSorted.length?<p className="fa-empty">No expenses recorded for this period.</p>:<div className="fa-record-list">
          {expensesSorted.map(e=><div className="fa-record" key={e.id}><div><strong>{e.description||"Expense"}</strong>
            <small>{e.category||"Uncategorised"} · {dateLabel(e.incurredAt||e.createdAt)}</small></div><b>{money(e.amount)}</b></div>)}
        </div>}
      </section>
      <SupplierPayables />
      <section className="fa-panel"><div className="fa-panel-title"><div><h2><FileText size={18}/> Purchasing orders</h2><p>Existing purchase orders, not supplier bills.</p></div></div>
        {!orders.length?<p className="fa-empty">No purchase orders found.</p>:<div className="fa-record-list">
          {orders.slice(0,12).map(o=><div className="fa-record" key={o.id}><div><strong>{o.reference||o.supplier||o.id}</strong>
            <small>{o.supplier||"Supplier"} · {o.status||"Unspecified status"}</small></div><b>{money(o.total)}</b></div>)}
        </div>}
      </section>
      <p className="fa-disclaimer">Supplier invoices, three-way PO/GRN/invoice matching, accounts-payable aging, bill payments, withholding tax and BIR 2307 are not yet implemented. Purchase orders are not treated as paid expenses.</p>
    </div>}

    {tab==="accounting" && <AccountingTax
      ledgerTransactions={ledgerTransactions} ledgerAdjustments={ledgerAdjustments}
      expenses={expenses} bills={bills} inventory={inventory}
      sessions={sessions} movements={movements} safeBalance={safeBalance}
      financeAccess={financeAccess}
    />}

    {tab==="business" && <>
      <div className="fa-toolbar"><label>Reporting period</label><select value={range} onChange={e=>setRange(e.target.value)}><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="all">All recorded dates</option></select><span>{period}</span></div>
      <section className="fa-panel"><div className="fa-panel-title"><div><h2>Executive Sales Pulse</h2><p>Posted sales ledger transactions; comparisons use the immediately preceding equal-length period.</p></div></div>
       {(() => {const span=range==="today"?86400000:range==="7"?604800000:range==="30"?2592000000:null;const now=new Date();const current=ledgerTransactions.filter(x=>summary.completed.some(o=>o.id===x.sourceSaleId||o.id===x.id));const prior=span?ledgerTransactions.filter(x=>{const d=asDate(x.paidAt||x.createdAt);return x.status==="completed"&&d&&d>=new Date(now.getTime()-2*span)&&d<new Date(now.getTime()-span);}):[];const net=current.reduce((n,x)=>n+Number(x.netSales||0),0),gross=current.reduce((n,x)=>n+Number(x.grossSales||0),0),old=prior.reduce((n,x)=>n+Number(x.netSales||0),0),v=old?((net-old)/old*100):null;const metric=(label,value,detail)=><article className="fa-metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;return <div className="fa-metrics">{metric("Gross Sales",money(gross),"Posted ledger")}{metric("Net Sales",money(net),v===null?"Comparison unavailable":(v>=0?"+":"")+v.toFixed(1)+"% vs prior period")}{metric("Average Ticket",money(summary.completed.length?net/summary.completed.length:0),"Net sales ÷ completed orders")}{metric("Completed Orders",String(summary.completed.length),prior.length+" in prior period")}</div>;})()}
      </section>
      <section className="fa-panel"><div className="fa-panel-title"><div><h2>Sales by channel</h2><p>Net sales and average ticket from posted channel tags.</p></div></div>
       {(() => {const rows=ledgerTransactions.filter(x=>summary.completed.some(o=>o.id===x.sourceSaleId||o.id===x.id));const groups={};rows.forEach(x=>{const k=String(x.channel||"Unspecified");groups[k]??={sales:0,orders:0};groups[k].sales+=Number(x.netSales||0);groups[k].orders++;});return Object.entries(groups).length?<div className="fa-record-list">{Object.entries(groups).map(([k,v])=><div className="fa-record" key={k}><div><strong>{k}</strong><small>{v.orders} orders · AOV {money(v.orders?v.sales/v.orders:0)}</small></div><b>{money(v.sales)}</b></div>)}</div>:<p className="fa-empty">No posted channel data for this period.</p>;})()}
      </section>
      <section className="fa-panel"><div className="fa-panel-title"><div><h2>Menu performance</h2><p>Popularity by completed item sales; contribution margin requires verified recipe and packaging cost.</p></div></div>
       {!topItems.length?<p className="fa-empty">No completed item sales for this period.</p>:<div className="fa-record-list">{topItems.map((item,i)=><div className="fa-record" key={item.name}><div><strong>{i+1}. {item.name}</strong><small>{item.qty} units · {money(item.revenue)} sales</small></div><b>Margin pending cost data</b></div>)}</div>}
      </section>
      <section className="fa-panel"><div className="fa-panel-title"><div><h2>Reports & Exports</h2><p>Existing reporting suite consolidated into this workspace.</p></div></div></section>
      <FinanceReports sales={sales} expenses={expenses} bills={bills} payments={payments} inventory={inventory} access={reportAccess} range={range}/>
      <p className="fa-disclaimer">Daypart/hourly heatmaps, PPA/RevPASH, theoretical-vs-actual food cost, labor/SPLH, waste %, channel contribution margin, KDS SLA, table turns, waitlist conversion, employee exception analytics, full menu-engineering quadrants and automated Z-reading digests require additional timestamped source records and are not inferred. Owner-only financial metrics remain permission-restricted.</p>
    </>}
  </section>;
}
