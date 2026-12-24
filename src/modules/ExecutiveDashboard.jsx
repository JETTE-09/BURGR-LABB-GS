import React, { useEffect, useMemo, useState } from "react";
import { collection, doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../firebase";
import { calculateDashboardMetrics } from "../services/dashboardMetrics";
import { getInventoryAlerts } from "../services/inventoryAlerts";
import {
  Activity, AlertTriangle, ArrowUpRight, ChefHat,
  CircleDollarSign, Package, RefreshCw, ShoppingBag,
  Wallet, Truck, Users, Receipt
} from "lucide-react";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toLocaleString("en-PH", {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});
const dateOf = value => {
  if (!value) return null;
  if (value?.toDate) return value.toDate();
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};
const rows = (snap, setter) =>
  setter(snap.docs.map(d => ({ id: d.id, ...d.data() })));

export default function ExecutiveDashboard({ onNavigate }) {
  const [records, setRecords] = useState({});
  const [loaded, setLoaded] = useState({});
  const [errors, setErrors] = useState([]);
  const [access, setAccess] = useState({});
  const [period, setPeriod] = useState("30");

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) {
      setErrors([{ key: "account", message: "Please sign in again." }]);
      return;
    }

    let stops = [];
    const stopMember = onSnapshot(
      doc(db, "stores", STORE, "members", user.uid),
      snap => {
        stops.forEach(stop => stop());
        stops = [];
        setRecords({});
        setLoaded({});
        setErrors([]);

        const member = snap.exists() ? snap.data() : null;
        const active = member?.active === true;
        const owner = active && member?.role === "owner";
        const p = member?.permissions || {};
        const allowed = {
          sales: owner || (active && p.sales?.read === true),
          kitchen: owner || (active && p.kitchen?.read === true),
          inventory: owner || (active && p.inventory?.read === true),
          finance: owner || (active && p.finance?.read === true),
          purchasing: owner || (active && p.purchasing?.read === true),
          workforce: owner || (active && p.workforce?.read === true),
          payroll: owner
        };
        setAccess(allowed);

        if (!active) {
          setErrors([{ key: "account", message: "Your staff profile is inactive or unavailable." }]);
          return;
        }

        const watch = (key, path) => {
          const permissionKey = ({ sessions: "finance", bills: "purchasing", payments: "purchasing", attendance: "workforce" })[key] || key;
          if (!allowed[permissionKey]) {
            setLoaded(v => ({ ...v, [key]: true }));
            return;
          }
          stops.push(onSnapshot(
            collection(db, "stores", STORE, ...path),
            snap => {
              setRecords(v => ({
                ...v,
                [key]: snap.docs.map(d => ({ id: d.id, ...d.data() }))
              }));
              setLoaded(v => ({ ...v, [key]: true }));
            },
            err => {
              setErrors(v => [...v.filter(x => x.key !== key), { key, message: err.message }]);
              setLoaded(v => ({ ...v, [key]: true }));
            }
          ));
        };

        watch("sales", ["sales"]);
        watch("kitchen", ["kitchen"]);
        watch("inventory", ["inventory"]);
        watch("finance", ["finance", "expenses", "records"]);
        watch("sessions", ["finance", "cashSessions", "records"]);
        watch("purchasing", ["purchasing", "orders", "records"]);
        watch("bills", ["purchasing", "bills", "records"]);
        watch("payments", ["purchasing", "payments", "records"]);
        watch("workforce", ["workforce", "shifts", "records"]);
        watch("attendance", ["workforce", "attendance", "records"]);
        watch("payroll", ["workforce", "payroll", "runs"]);
      },
      err => setErrors([{ key: "account", message: err.message }])
    );

    return () => {
      stopMember();
      stops.forEach(stop => stop());
    };
  }, []);

  const data = useMemo(
    () => calculateDashboardMetrics(records, period),
    [records, period]
  );

  const ready = key => loaded[key] === true;
  const rangeLabel = period === "all" ? "All recorded dates" : `Last ${period} days`;
  const daily = data.dailySummary;

  const kpis = [
    access.sales && {
      label: "Completed sales", value: ready("sales") ? data.completed.length : "—",
      detail: rangeLabel, icon: ShoppingBag
    },
    access.sales && {
      label: "Sales revenue", value: ready("sales") ? money(data.revenue) : "—",
      detail: "Completed POS orders only", icon: CircleDollarSign
    },
    access.inventory && {
      label: "Low-stock materials", value: ready("inventory") ? data.stockAlerts.length : "—",
      detail: "At or below reorder level", icon: Package
    },
    access.kitchen && {
      label: "Open kitchen tickets", value: ready("kitchen") ? data.activeKitchen.length : "—",
      detail: "Active workflow tickets", icon: ChefHat
    },
    access.finance && {
      label: "Recorded expenses", value: ready("finance") ? money(data.expenseTotal) : "—",
      detail: rangeLabel, icon: Receipt
    },
    access.purchasing && {
      label: "Supplier balances", value: ready("bills") ? money(data.outstanding) : "—",
      detail: "Outstanding recorded bills", icon: Truck
    }
  ].filter(Boolean);

  const failed = errors.length > 0;

  return <section className="ed-dashboard">
    <div className="ed-heading">
      <div>
        <div className="eyebrow">BUSINESS OPERATIONS · LIVE OVERVIEW</div>
        <h1>Executive Dashboard</h1>
        <p className="lead">A permission-aware view of business activity and recorded transactions.</p>
      </div>
      <div className="ed-heading-actions">
        <select aria-label="Dashboard reporting period" value={period} onChange={e => setPeriod(e.target.value)}>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="all">All recorded dates</option>
        </select>
        <span className="ed-live"><span/> Live data</span>
      </div>
    </div>

    {failed && <div className="ed-warning">
      <AlertTriangle size={16}/>
      <span>Some data could not be read: {errors.map(x => x.key).join(", ")}. Check access or connection.</span>
    </div>}

    {!Object.keys(access).length && !failed &&
      <p className="ed-empty">Verifying dashboard access…</p>}

    {!!kpis.length && <div className="ed-kpis">
      {kpis.map(({ label, value, detail, icon: Icon }) =>
        <article className="ed-kpi" key={label}>
          <div className="ed-kpi-label"><Icon size={17}/><span>{label}</span></div>
          <strong>{value}</strong><small>{detail}</small>
        </article>
      )}
    </div>}

    <div className="ed-main-grid">
      {access.sales && <section className="ed-panel">
        <div className="ed-panel-head"><div><span className="eyebrow">DAILY BUSINESS SUMMARY</span><h2>Today's sales</h2></div><CircleDollarSign size={20}/></div>
        {!ready("sales") ? <p className="ed-empty">Loading sales summary…</p> : <>
          <p className="ed-summary-number">{money(daily.todaySales.total)}</p>
          <p className="ed-empty">{daily.todaySales.count} completed orders · recorded order totals</p>
          <div className="ed-stock-row"><span>Gross sales</span><strong>{money(daily.todaySales.gross)}</strong></div>
          <div className="ed-stock-row"><span>Discounts</span><strong>{money(daily.todaySales.discounts)}</strong></div>
          <div className="ed-stock-row"><span>Previous day total</span><strong>{money(daily.yesterdaySales.total)}</strong></div>
          <div className="ed-stock-row"><span>Previous day orders</span><strong>{daily.yesterdaySales.count}</strong></div>
        </>}
      </section>}
      {(access.finance || access.purchasing) && <section className="ed-panel">
        <div className="ed-panel-head"><div><span className="eyebrow">DAILY PAYMENTS</span><h2>Expenses & supplier payments</h2></div><Receipt size={20}/></div>
        {access.finance && (!ready("finance") ? <p className="ed-empty">Loading expenses…</p> : <>
          <div className="ed-stock-row"><span>Recorded expenses</span><strong>{money(daily.expenses)}</strong></div>
          <p className="ed-empty">{daily.expenseCount} expense entries</p>
        </>)}
        {access.purchasing && (!ready("payments") ? <p className="ed-empty">Loading supplier payments…</p> : <>
          <div className="ed-stock-row"><span>Supplier payments</span><strong>{money(daily.supplierPayments)}</strong></div>
          <p className="ed-empty">{daily.supplierPaymentCount} payment records · separate from expenses</p>
        </>)}
      </section>}
      {access.inventory && <section className="ed-panel">
        <div className="ed-panel-head"><div><span className="eyebrow">INVENTORY ALERTS</span><h2>Replenishment status</h2></div><Package size={20}/></div>
        {!ready("inventory") ? <p className="ed-empty">Loading stock alerts…</p> : <>
          <div className="ed-stock-row"><span>Low-stock ingredients</span><strong>{daily.lowStockCount}</strong></div>
          <div className="ed-stock-row"><span>Out of stock</span><strong>{daily.outOfStockCount}</strong></div>
        </>}
      </section>}
      {access.kitchen && <section className="ed-panel">
        <div className="ed-panel-head"><div><span className="eyebrow">OPERATIONS</span><h2>Active kitchen activity</h2></div><ChefHat size={20}/></div>
        {!ready("kitchen") ? <p className="ed-empty">Loading operations…</p> : <p className="ed-summary-number">{daily.activeKitchenCount}</p>}
        <p className="ed-empty">Orders in active kitchen workflow.</p>
      </section>}
    </div>

    <div className="ed-main-grid">
      {access.inventory && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">INVENTORY HEALTH</span><h2>Raw material position</h2></div>
          <Activity size={20}/>
        </div>
        {!ready("inventory") ? <p className="ed-empty">Loading inventory…</p> :
          !data.materials.length ? <p className="ed-empty">No raw materials recorded yet.</p> :
          <div className="ed-stock-list">{data.materials.slice(0, 8).map(item => {
            const stock = Number(item.stockOnHand) || 0;
            const threshold = Number(item.reorderLevel ?? item.minimumStock ?? item.lowStockAt);
            const low = getInventoryAlerts([item]).length > 0;
            return <div className="ed-stock-row" key={item.id}>
              <div><strong>{item.name || item.productName || item.title || "Unnamed ingredient"}</strong>
                <small>{item.unit || "Units"}</small></div>
              <span className={low ? "is-low" : "is-healthy"}>{stock.toLocaleString("en-PH")} {item.unit || ""}</span>
            </div>;
          })}</div>}
        <button className="ed-text-button" onClick={() => onNavigate("inventory")}>Manage stock <ArrowUpRight size={15}/></button>
      </section>}

      {access.kitchen && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">KITCHEN ACTIVITY</span><h2>Open kitchen tickets</h2></div>
          <ChefHat size={20}/>
        </div>
        {!ready("kitchen") ? <p className="ed-empty">Loading kitchen…</p> :
          <p className="ed-summary-number">{data.activeKitchen.length}</p>}
        <button className="ed-text-button" onClick={() => onNavigate("sales")}>Open sales & kitchen <ArrowUpRight size={15}/></button>
      </section>}

      {access.finance && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">FINANCE</span><h2>Recorded expenses</h2></div>
          <Receipt size={20}/>
        </div>
        {!ready("finance") ? <p className="ed-empty">Loading expenses…</p> : <>
          <p className="ed-summary-number">{money(data.expenseTotal)}</p>
          <p className="ed-empty">{data.expenses.length} recorded expense entries · {rangeLabel}</p>
        </>}
        <button className="ed-text-button" onClick={() => onNavigate("finance")}>Open finance <ArrowUpRight size={15}/></button>
      </section>}

      {access.purchasing && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">PURCHASING</span><h2>Supplier balances & orders</h2></div>
          <Truck size={20}/>
        </div>
        {!ready("bills") || !ready("purchasing") ? <p className="ed-empty">Loading purchasing…</p> : <>
          <p className="ed-summary-number">{money(data.outstanding)}</p>
          <p className="ed-empty">{data.openOrders.length} open purchase orders. PO values are not expenses.</p>
        </>}
      </section>}

      {access.finance && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">CASH ACTIVITY</span><h2>Drawer sessions</h2></div>
          <Wallet size={20}/>
        </div>
        {!ready("sessions") ? <p className="ed-empty">Loading drawer sessions…</p> : <>
          <p className="ed-summary-number">{data.openSessions.length} open</p>
          <p className="ed-empty">{(records.sessions || []).length} recorded sessions. No cash reconciliation is calculated here.</p>
        </>}
        <button className="ed-text-button" onClick={() => onNavigate("finance")}>Open finance <ArrowUpRight size={15}/></button>
      </section>}

      {access.workforce && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">WORKFORCE</span><h2>Shift & attendance activity</h2></div>
          <Users size={20}/>
        </div>
        {!ready("workforce") || !ready("attendance") ? <p className="ed-empty">Loading workforce…</p> : <>
          <p className="ed-summary-number">{data.shifts.length} shifts</p>
          <p className="ed-empty">{data.attendance.length} attendance events · {rangeLabel}</p>
        </>}
        <button className="ed-text-button" onClick={() => onNavigate("people")}>Open workforce <ArrowUpRight size={15}/></button>
      </section>}

      {access.payroll && <section className="ed-panel">
        <div className="ed-panel-head">
          <div><span className="eyebrow">OWNER SUMMARY</span><h2>Payroll records</h2></div>
          <Users size={20}/>
        </div>
        {!ready("payroll") ? <p className="ed-empty">Loading payroll…</p> : <>
          <p className="ed-summary-number">{data.payroll.length}</p>
          <p className="ed-empty">Recorded payroll runs. Figures reflect saved records, not statutory validation.</p>
        </>}
        <button className="ed-text-button" onClick={() => onNavigate("people")}>Open workforce <ArrowUpRight size={15}/></button>
      </section>}
    </div>


    {access.sales && <section className="ed-panel ed-recent">
      <div className="ed-panel-head">
        <div><span className="eyebrow">BUSINESS INSIGHTS</span><h2>Sales and customer performance</h2></div>
        <span className="ed-period">{rangeLabel}</span>
      </div>
      {!ready("sales") ? <p className="ed-empty">Loading business insights…</p> : <>
        <div className="ed-main-grid">
          <div>
            <p className="ed-empty">Average completed order</p>
            <p className="ed-summary-number">{money(data.businessInsights.averageOrderValue)}</p>
          </div>
          <div>
            <p className="ed-empty">Repeat customers</p>
            <p className="ed-summary-number">{data.businessInsights.repeatCustomers}</p>
            <p className="ed-empty">{data.businessInsights.repeatCustomerRate.toFixed(1)}% of linked customers</p>
          </div>
          <div>
            <p className="ed-empty">Linked customers</p>
            <p className="ed-summary-number">{data.businessInsights.customerCount}</p>
            <p className="ed-empty">{data.businessInsights.unlinkedOrders} orders without a linked profile</p>
          </div>
        </div>

        <div className="ed-main-grid">
          <div>
            <h3>Top-selling products</h3>
            {!data.businessInsights.products.length ? <p className="ed-empty">No item sales recorded.</p> :
              data.businessInsights.products.map(item => <div className="ed-stock-row" key={item.id}>
                <span>{item.name} · {item.quantity} sold</span><strong>{money(item.revenue)}</strong>
              </div>)}
          </div>
          <div>
            <h3>Slowest recorded menu sales</h3>
            {!data.businessInsights.slowMoving.length ? <p className="ed-empty">No active menu items found.</p> :
              data.businessInsights.slowMoving.map(item => <div className="ed-stock-row" key={item.id}>
                <span>{item.name}</span><strong>{item.quantity} sold</strong>
              </div>)}
            <p className="ed-empty">Based on the selected period; zero means no recorded completed sales.</p>
          </div>
        </div>

        <h3>Sales trends</h3>
        <p className="ed-empty">Daily · last 7 days</p>
        {data.businessInsights.dailyTrend.map(item => <div className="ed-stock-row" key={item.label}>
          <span>{item.label}</span><strong>{money(item.total)}</strong>
        </div>)}
        <p className="ed-empty">Weekly · last 8 weeks</p>
        {data.businessInsights.weeklyTrend.map(item => <div className="ed-stock-row" key={item.label}>
          <span>Week of {item.label}</span><strong>{money(item.total)}</strong>
        </div>)}
        <p className="ed-empty">Monthly · last 6 months</p>
        {data.businessInsights.monthlyTrend.map(item => <div className="ed-stock-row" key={item.label}>
          <span>{item.label}</span><strong>{money(item.total)}</strong>
        </div>)}

        <div className="ed-main-grid">
          <div>
            <h3>Busiest sales hours</h3>
            {!data.businessInsights.peakHours.length ? <p className="ed-empty">No time data available.</p> :
              data.businessInsights.peakHours.map(item => <div className="ed-stock-row" key={item.hour}>
                <span>{String(item.hour).padStart(2, "0")}:00–{String(item.hour + 1).padStart(2, "0")}:00</span>
                <strong>{item.count} orders</strong>
              </div>)}
          </div>
          <div>
            <h3>Busiest weekdays</h3>
            {!data.businessInsights.peakWeekdays.length ? <p className="ed-empty">No weekday data available.</p> :
              data.businessInsights.peakWeekdays.map(item => <div className="ed-stock-row" key={item.day}>
                <span>{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][item.day]}</span>
                <strong>{item.count} orders</strong>
              </div>)}
          </div>
        </div>

        <h3>Repeat customer activity</h3>
        {!data.businessInsights.topCustomers.length ? <p className="ed-empty">No linked customer purchases recorded.</p> :
          data.businessInsights.topCustomers.map(item => <div className="ed-stock-row" key={item.id}>
            <span>{item.name} · {item.orders} orders</span><strong>{money(item.spend)}</strong>
          </div>)}
      </>}
      <p className="ed-empty">Insights use completed orders only. Trends use local device dates. Unlinked walk-in orders are excluded from customer metrics. Low sales do not establish profitability or product quality.</p>
    </section>}

    {access.sales && <section className="ed-panel ed-recent">
      <div className="ed-panel-head">
        <div><span className="eyebrow">SALES ACTIVITY</span><h2>Recent completed orders</h2></div>
        <span className="ed-period">{rangeLabel}</span>
      </div>
      {!ready("sales") ? <p className="ed-empty">Loading sales…</p> :
        !data.recent.length ? <p className="ed-empty">No completed orders recorded in this period.</p> :
        <div className="ed-orders">{data.recent.map(order =>
          <div className="ed-order-row" key={order.id}>
            <div><strong>{order.orderNumber || order.id}</strong>
              <small>{order.serviceType || "POS"} · {dateOf(order.completedAt || order.createdAt)?.toLocaleString("en-PH") || "Date unavailable"}</small></div>
            <b>{money(order.total)}</b>
          </div>
        )}</div>}
      <button className="ed-text-button" onClick={() => onNavigate("sales")}>Open sales <ArrowUpRight size={15}/></button>
    </section>}

    <p className="ed-footnote"><RefreshCw size={13}/>
      Figures update from Firestore. Revenue includes completed POS orders only.
      Expenses include saved expense records only. This dashboard does not calculate profit,
      statutory payroll compliance, or cash over/short.
    </p>
  </section>;
}
