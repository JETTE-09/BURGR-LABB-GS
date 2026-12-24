import React, {useMemo} from "react";
import {Download, Printer, FileText} from "lucide-react";

const money = n => "₱" + Number(n || 0).toLocaleString("en-PH", {
  minimumFractionDigits:2, maximumFractionDigits:2
});
const dateOf = v => {
  if (v?.toDate) return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === "string" || typeof v === "number") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};
const dateKey = v => {
  const d = dateOf(v);
  if (!d) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,"0");
  const day = String(d.getDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
};
const balanceOf = b => Math.max(0, Number(
  b.balance ?? (Number(b.amount||0)-Number(b.paidAmount||0))
));
const csvCell = v => `"${String(v ?? "").replace(/"/g,'""')}"`;

export default function FinanceReports({
  sales=[], expenses=[], bills=[], payments=[], inventory=[],
  access={}, range="30"
}) {
  const report = useMemo(() => {
    const now = new Date();
    const start = new Date(now);
    start.setHours(0,0,0,0);
    if (range === "7") start.setDate(start.getDate()-6);
    else if (range === "30") start.setDate(start.getDate()-29);
    else if (range === "all") start.setTime(0);
    const inside = value => {
      const d = dateOf(value);
      return !!d && (range==="all" || (d>=start && d<=now));
    };
    const completed = sales.filter(s =>
      s.status==="completed" && inside(s.completedAt||s.createdAt));
    const recordedExpenses = expenses.filter(e =>
      inside(e.incurredAt||e.createdAt));
    const revenue = completed.reduce((n,s)=>n+Math.max(0,Number(s.total)||0),0);
    const expenseTotal = recordedExpenses.reduce(
      (n,e)=>n+Math.max(0,Number(e.amount)||0),0);
    const categories = {};
    recordedExpenses.forEach(e=>{
      const key=e.category||"Uncategorised";
      categories[key]=(categories[key]||0)+Math.max(0,Number(e.amount)||0);
    });
    const daily = {};
    completed.forEach(s=>{
      const key=dateKey(s.completedAt||s.createdAt)||"Date unavailable";
      daily[key]=(daily[key]||0)+Math.max(0,Number(s.total)||0);
    });
    const outstanding = bills.reduce((n,b)=>n+balanceOf(b),0);
    const valuation = inventory.reduce((acc,p)=>{
      const qty=Number(p.stockOnHand);
      const cost=Number(p.costPrice);
      if (typeof p.stockOnHand==="number" &&
          p.costPrice!=null && Number.isFinite(cost) && cost>=0 &&
          Number.isFinite(qty) && qty>=0) {
        acc.value += qty*cost;
        acc.valued += 1;
      } else if (typeof p.stockOnHand==="number") acc.unvalued += 1;
      return acc;
    },{value:0,valued:0,unvalued:0});
    return {
      completed,recordedExpenses,revenue,expenseTotal,
      categories:Object.entries(categories).sort((a,b)=>b[1]-a[1]),
      daily:Object.entries(daily).sort((a,b)=>a[0].localeCompare(b[0])),
      outstanding,valuation
    };
  },[sales,expenses,bills,inventory,range]);

  const period = range==="today"?"Today":range==="7"?"Last 7 days":
    range==="30"?"Last 30 days":"All recorded dates";

  function exportCsv() {
    const rows=[["BURGR LABB — Finance Reports"],["Period",period],[],
      ["DAILY COMPLETED SALES"],["Date","Completed orders","Revenue"]];
    report.daily.forEach(([day,total])=>{
      const count=report.completed.filter(s=>
        dateKey(s.completedAt||s.createdAt)===day).length;
      rows.push([day,count,total.toFixed(2)]);
    });
    rows.push([],["EXPENSES BY CATEGORY"],["Category","Amount"]);
    report.categories.forEach(([name,total])=>rows.push([name,total.toFixed(2)]));
    rows.push([],["SUPPLIER BILLS"],["Supplier","Bill reference","Bill amount","Paid","Balance"]);
    if(access.purchasing) bills.forEach(b=>rows.push([
      b.supplierName||"Supplier",b.invoiceReference||b.id,
      Number(b.amount||0).toFixed(2),Number(b.paidAmount||0).toFixed(2),
      balanceOf(b).toFixed(2)
    ]));
    rows.push([],["SUPPLIER PAYMENTS"],["Supplier","Date","Method","Reference","Amount"]);
    if(access.purchasing) payments.forEach(p=>rows.push([
      p.supplierName||"Supplier",p.paymentDate||"",p.method||"",
      p.reference||"",Number(p.amount||0).toFixed(2)
    ]));
    rows.push([],["INVENTORY VALUATION"],["Valued items","Unvalued stock items","Recorded valuation"]);
    if(access.inventory) rows.push([
      report.valuation.valued,report.valuation.unvalued,
      report.valuation.value.toFixed(2)
    ]);
    const csv="\uFEFF"+rows.map(row=>row.map(csvCell).join(",")).join("\r\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");
    a.href=url;a.download=`burgr-labb-finance-${dateKey(new Date())}.csv`;
    a.click();URL.revokeObjectURL(url);
  }

  return <div className="fa-workspace fa-reports">
    <div className="fa-toolbar fa-report-actions">
      <span>{period} · Read-only reports</span>
      <button className="fa-primary" type="button" onClick={exportCsv}>
        <Download size={15}/> Export CSV
      </button>
      <button className="fa-primary" type="button" onClick={()=>window.print()}>
        <Printer size={15}/> Print / Save PDF
      </button>
    </div>

    <div className="fa-metrics">
      <article className="fa-metric"><span>Completed sales</span>
        <strong>{money(report.revenue)}</strong>
        <small>{report.completed.length} completed orders</small></article>
      <article className="fa-metric"><span>Recorded expenses</span>
        <strong>{money(report.expenseTotal)}</strong>
        <small>{report.recordedExpenses.length} expense entries</small></article>
      <article className="fa-metric"><span>Sales less expenses</span>
        <strong>{money(report.revenue-report.expenseTotal)}</strong>
        <small>Not net profit</small></article>
    </div>

    <section className="fa-panel">
      <div className="fa-panel-title"><div><h2><FileText size={18}/> Daily sales report</h2>
        <p>Completed POS orders only.</p></div></div>
      {!report.daily.length?<p className="fa-empty">No completed sales in this period.</p>:
        <div className="fa-record-list">{report.daily.map(([day,total])=>
          <div className="fa-record" key={day}><div><strong>{day}</strong>
            <small>{report.completed.filter(s=>dateKey(s.completedAt||s.createdAt)===day).length} orders</small>
          </div><b>{money(total)}</b></div>)}</div>}
    </section>

    <section className="fa-panel">
      <div className="fa-panel-title"><div><h2>Expenses by category</h2>
        <p>Recorded expense entries only.</p></div></div>
      {!report.categories.length?<p className="fa-empty">No expenses recorded in this period.</p>:
        <div className="fa-record-list">{report.categories.map(([name,total])=>
          <div className="fa-record" key={name}><strong>{name}</strong><b>{money(total)}</b></div>)}</div>}
    </section>

    {access.purchasing ? <>
      <section className="fa-panel">
        <div className="fa-panel-title"><div><h2>Supplier balances</h2>
          <p>Outstanding bill balances; not counted as expenses here.</p></div>
          <strong>{money(report.outstanding)}</strong></div>
        {!bills.length?<p className="fa-empty">No supplier bills recorded.</p>:
          <div className="fa-record-list">{bills.map(b=>
            <div className="fa-record" key={b.id}><div>
              <strong>{b.supplierName||"Supplier"} · {b.invoiceReference||b.id}</strong>
              <small>Bill {money(b.amount)} · Paid {money(b.paidAmount)}</small>
            </div><b>{money(balanceOf(b))}</b></div>)}</div>}
      </section>
      <section className="fa-panel">
        <div className="fa-panel-title"><div><h2>Supplier payment history</h2>
          <p>Payments are shown separately and are not added to expenses.</p></div></div>
        {!payments.length?<p className="fa-empty">No supplier payments recorded.</p>:
          <div className="fa-record-list">{[...payments].sort((a,b)=>
            String(b.paymentDate||"").localeCompare(String(a.paymentDate||""))).map(p=>
            <div className="fa-record" key={p.id}><div>
              <strong>{p.supplierName||"Supplier"}</strong>
              <small>{p.paymentDate||"Date unavailable"} · {p.method||"Method unspecified"} · {p.reference||"No reference"}</small>
            </div><b>{money(p.amount)}</b></div>)}</div>}
      </section>
    </>:<p className="fa-disclaimer">Supplier reports are restricted: purchasing read permission is required.</p>}

    {access.inventory ? <section className="fa-panel">
      <div className="fa-panel-title"><div><h2>Inventory valuation</h2>
        <p>Recorded stock quantity × recorded unit cost.</p></div>
        <strong>{money(report.valuation.value)}</strong></div>
      <div className="fa-record"><strong>Items with known cost and stock</strong><b>{report.valuation.valued}</b></div>
      <div className="fa-record"><strong>Stock items missing a usable cost</strong><b>{report.valuation.unvalued}</b></div>
    </section>:<p className="fa-disclaimer">Inventory valuation is restricted: inventory read permission is required.</p>}

    <p className="fa-disclaimer">These are operational reports, not statutory financial statements, tax returns, BIR reports, or a net-profit calculation. Inventory valuation excludes items without a recorded cost. Supplier payments are not treated as expenses to avoid double counting.</p>
  </div>;
}
