import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp } from "firebase/firestore";
import { ClipboardList, Plus, TrendingDown, AlertTriangle, Search, ShieldCheck } from "lucide-react";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const money = n => "₱" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const REASONS = [
  { group: "Prep & kitchen errors", codes: [
    ["burned_overcooked", "Burned / Overcooked", "cogs_waste"],
    ["dropped_contaminated", "Dropped / Contaminated", "cogs_waste"],
    ["wrong_build_modifier", "Wrong Build / Modifier Mistake", "cogs_waste"],
    ["prep_loss", "Preparation Loss", "cogs_waste"]
  ]},
  { group: "Spoilage & expiry", codes: [
    ["expired_shelf_life", "Expired / Past Shelf-Life", "cogs_waste"],
    ["cold_chain_failure", "Cold-Chain / Equipment Failure", "cogs_waste"],
    ["delivery_damage", "Damaged in Delivery / Receiving", "supplier_claim"]
  ]},
  { group: "Staff meals & shift perks", codes: [
    ["staff_meal", "Staff Meal", "staff_meals"]
  ]},
  { group: "R&D, tasting & quality", codes: [
    ["rd_tasting", "R&D / Tasting / Quality Control", "product_development"]
  ]},
  { group: "Customer returns & comps", codes: [
    ["customer_return", "Customer Return / Comp", "cogs_waste"]
  ]}
];
const REASON_MAP = Object.fromEntries(REASONS.flatMap(g => g.codes.map(x => [x[0], { label: x[1], account: x[2], group: g.group }])));
const STATIONS = ["Grill", "Fryer", "Assembly / Expo", "Chiller", "Prep", "Receiving", "Front Counter", "Other"];
const dateKey = d => {
  const x = d?.toDate ? d.toDate() : d instanceof Date ? d : null;
  return x ? x.toLocaleDateString("en-CA") : "";
};

export default function WasteLog() {
  const [items, setItems] = useState([]);
  const [records, setRecords] = useState([]);
  const [members, setMembers] = useState([]);
  const [sales, setSales] = useState([]);
  const [role, setRole] = useState("");
  const [mode, setMode] = useState("raw");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [reasonCode, setReasonCode] = useState("burned_overcooked");
  const [station, setStation] = useState("Grill");
  const [employeeId, setEmployeeId] = useState("");
  const [orderId, setOrderId] = useState("");
  const [notes, setNotes] = useState("");
  const [period, setPeriod] = useState("7");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => onSnapshot(collection(db, ...ROOT, "inventory"), snap => {
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.active !== false)
      .sort((a,b) => (a.name || "").localeCompare(b.name || ""));
    setItems(rows);
    if (!itemId && rows.length) setItemId(rows.find(x => x.recordType === "raw_material")?.id || rows[0].id);
  }, err => setError("Inventory access error: " + err.message)), []);
  useEffect(() => onSnapshot(collection(db, ...ROOT, "inventory", "waste", "records"), snap =>
    setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
  err => setError("Waste history access error: " + err.message)), []);
  useEffect(() => {
    const uid = auth.currentUser?.uid || "_";
    return onSnapshot(doc(db, ...ROOT, "members", uid), snap => setRole(snap.exists() ? snap.data().role || "" : ""));
  }, []);
  useEffect(() => onSnapshot(collection(db, ...ROOT, "members"), snap =>
    setMembers(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.active !== false)),
  () => setMembers([])), []);
  useEffect(() => onSnapshot(collection(db, ...ROOT, "sales"), snap =>
    setSales(snap.docs.map(d => ({ id: d.id, ...d.data() })).slice(0, 200)),
  () => setSales([])), []);

  const manager = ["owner", "manager"].includes(role);
  const selected = items.find(x => x.id === itemId);
  const menuItems = items.filter(x => x.isMenuItem === true && x.active !== false && x.stockMode !== "stocked" && Array.isArray(x.recipe) && x.recipe.length);
  const finished = menuItems.find(x => x.id === itemId);
  const qty = Number(quantity);
  const reason = REASON_MAP[reasonCode];
  const recipeLines = mode === "finished" ? (finished?.recipe || []).map(line => {
    const ingredient = items.find(x => x.id === line.ingredientId);
    return { ...line, ingredient, amount: qty * Number(line.quantity || 0) };
  }) : [];
  const estimate = mode === "finished"
    ? recipeLines.reduce((sum, line) => sum + line.amount * Number(line.ingredient?.averageCost ?? line.ingredient?.costPrice ?? line.unitCost ?? 0), 0)
    : qty * Number(selected?.averageCost ?? selected?.weightedAverageCost ?? selected?.costPrice ?? 0);
  const missingCost = mode === "finished"
    ? recipeLines.some(x => !x.ingredient || (x.ingredient.averageCost == null && x.ingredient.weightedAverageCost == null && x.ingredient.costPrice == null && x.unitCost == null))
    : !selected || (selected.averageCost == null && selected.weightedAverageCost == null && selected.costPrice == null);
  const highValue = estimate >= 100;
  const today = dateKey(new Date());
  const recent = records.filter(r => {
    const d = r.createdAt?.toDate ? r.createdAt.toDate() : null;
    return d && (Date.now() - d.getTime()) <= Number(period) * 86400000;
  });
  const wasteCost = recent.filter(r => r.reasonCode !== "staff_meal").reduce((s,r) => s + Number(r.calculatedPesoCost || r.estimatedCost || 0), 0);
  const staffMealsCost = recent.filter(r => r.reasonCode === "staff_meal").reduce((s,r) => s + Number(r.calculatedPesoCost || r.estimatedCost || 0), 0);
  const topItems = Object.values(recent.filter(r => r.reasonCode !== "staff_meal").reduce((acc,r) => {
    const key = r.itemName || r.itemId || "Unknown";
    acc[key] ||= { name: key, cost: 0, qty: 0 };
    acc[key].cost += Number(r.calculatedPesoCost || r.estimatedCost || 0);
    acc[key].qty += Number(r.quantity || 0);
    return acc;
  }, {})).sort((a,b) => b.cost - a.cost).slice(0,5);
  const byStation = Object.values(recent.reduce((acc,r) => {
    const key = r.station || "Unspecified";
    acc[key] ||= { name: key, cost: 0, count: 0 };
    acc[key].cost += Number(r.calculatedPesoCost || r.estimatedCost || 0);
    acc[key].count++;
    return acc;
  }, {})).sort((a,b) => b.cost - a.cost);
  const mealCounts = recent.filter(r => r.reasonCode === "staff_meal").reduce((acc,r) => {
    const key = r.employeeId || "Unassigned";
    acc[key] = (acc[key] || 0) + Number(r.quantity || 1);
    return acc;
  }, {});
  const filteredRecords = records.filter(r => [r.itemName,r.reasonLabel,r.station,r.employeeName,r.orderNumber,r.notes].some(v => String(v || "").toLowerCase().includes(search.toLowerCase())));

  async function save(e) {
    e.preventDefault(); setError(""); setMessage("");
    if (!manager) return setError("Waste posting currently requires an owner or manager account under the active inventory permissions.");
    if (!Number.isFinite(qty) || qty <= 0) return setError("Enter a quantity greater than zero.");
    if (missingCost) return setError("Set a moving-average or unit cost for every affected ingredient before posting.");
    if (mode === "raw" && !selected) return setError("Select an inventory ingredient or prep batch.");
    if (mode === "finished" && (!finished || !recipeLines.length || recipeLines.some(x => !x.ingredient))) return setError("This menu item has no complete saved BOM.");
    if (reasonCode === "staff_meal" && !employeeId) return setError("Select the employee receiving the shift meal.");
    if (highValue && !manager) return setError("A manager approval is required for waste entries of ₱100 or more.");
    if (reasonCode === "delivery_damage" && !notes.trim()) return setError("Add receiving details for a supplier-damage claim.");
    setBusy(true);
    try {
      const wasteRef = doc(collection(db, ...ROOT, "inventory", "waste", "records"));
      const targets = mode === "raw"
        ? [{ itemId: selected.id, itemName: selected.name, amount: qty, unit: selected.unit || "unit" }]
        : recipeLines.map(line => ({ itemId: line.ingredientId, itemName: line.ingredient.name, amount: line.amount, unit: line.ingredient.unit || line.unit || "unit", unitCost: line.unitCost }));
      const inventoryRefs = targets.map(x => doc(db, ...ROOT, "inventory", x.itemId));
      const movementRefs = targets.map(x => doc(collection(db, ...ROOT, "inventory", x.itemId, "movements")));
      const actorUid = auth.currentUser?.uid || null;
      const employee = members.find(x => x.id === employeeId);
      const order = sales.find(x => x.id === orderId);

      await runTransaction(db, async tx => {
        const snaps = await Promise.all(inventoryRefs.map(ref => tx.get(ref)));
        const verified = snaps.map((snap,i) => {
          if (!snap.exists()) throw new Error("An affected inventory ingredient no longer exists.");
          const data = snap.data();
          const before = Number(data.stockOnHand);
          if (!Number.isFinite(before) || before < 0) throw new Error(data.name + " has no verified stock balance.");
          if (targets[i].amount > before) throw new Error("Insufficient stock for " + (data.name || targets[i].itemName) + ".");
          const unitCost = Number(data.averageCost ?? data.weightedAverageCost ?? data.costPrice ?? targets[i].unitCost ?? 0);
          return { ...targets[i], data, before, after: before - targets[i].amount, unitCost, lineCost: targets[i].amount * unitCost };
        });
        verified.forEach((line,i) => {
          tx.update(inventoryRefs[i], { stockOnHand: line.after, updatedAt: serverTimestamp(), updatedBy: actorUid });
          tx.set(movementRefs[i], {
            type: "waste", reasonCode, reason: "Waste · " + reason.label,
            quantityBefore: line.before, quantityChange: -line.amount, quantityAfter: line.after,
            enteredQuantity: line.amount, enteredUnit: line.unit, baseUnit: line.data.baseUnit || line.data.unit || line.unit,
            unitCostAtPosting: line.unitCost, calculatedPesoCost: line.lineCost,
            wasteRecordId: wasteRef.id, actorUid, createdAt: serverTimestamp()
          });
        });
        tx.set(wasteRef, {
          status: "posted", mode, itemId: mode === "raw" ? selected.id : finished.id,
          itemName: mode === "raw" ? selected.name : finished.name,
          quantity: qty, unit: mode === "raw" ? selected.unit || "unit" : "menu item",
          reasonCode, reasonLabel: reason.label, financialBucket: reason.group, expenseAccount: reason.account,
          station, employeeId: reasonCode === "staff_meal" ? employeeId : null,
          employeeName: reasonCode === "staff_meal" ? (employee?.name || employee?.displayName || employee?.email || employeeId) : null,
          orderId: orderId || null, orderNumber: order?.orderNumber || order?.orderNo || null,
          notes: notes.trim(), calculatedPesoCost: verified.reduce((sum, x) => sum + x.lineCost, 0), estimatedCost: verified.reduce((sum, x) => sum + x.lineCost, 0),
          costMethod: "moving_weighted_average_snapshot", costLines: verified.map(x => ({
            itemId: x.itemId, itemName: x.itemName, quantity: x.amount, unit: x.unit,
            unitCost: x.unitCost, cost: x.lineCost
          })),
          movementIds: movementRefs.map(x => x.id), loggedByUserId: actorUid,
          actorUid, createdAt: serverTimestamp(), approvalStatus: "manager_posted",
          approvedByUserId: actorUid, approvedAt: serverTimestamp(),
          approvalThreshold: 100, photoRequired: highValue || ["expired_shelf_life","delivery_damage"].includes(reasonCode),
          photoStatus: "not_configured"
        });
      });
      setQuantity("1"); setNotes(""); setOrderId(""); setMessage("Waste posted. Inventory deductions, immutable movement entries and cost snapshot were committed together.");
    } catch (err) { setError("Could not post waste: " + err.message); }
    finally { setBusy(false); }
  }

  return <section className="ic-workspace">
    <div className="ic-heading"><div>
      <div className="eyebrow">INVENTORY CONTROL · LOSS MANAGEMENT</div>
      <h1>Waste & Spoilage Log</h1>
      <p className="lead">Explain every kitchen loss, cost it at the current inventory valuation, and post matching ledger deductions.</p>
    </div></div>

    {error && <div className="ic-alert error">{error}</div>}
    {message && <div className="ic-alert success">{message}</div>}
    {!manager && <div className="ic-alert"><ShieldCheck size={16}/> Posting is currently restricted to owner / manager accounts by the active inventory write permissions. Staff PIN approvals and staff self-posting require a separate secure permission workflow.</div>}

    <div className="ic-kpi-grid">
      <div className="ic-kpi"><span>Waste cost · {period} days</span><strong>{money(wasteCost)}</strong><small>Excludes staff meals</small></div>
      <div className="ic-kpi"><span>Staff meal cost</span><strong>{money(staffMealsCost)}</strong><small>Tracked as employee benefit</small></div>
      <div className="ic-kpi"><span>Logged entries</span><strong>{recent.length}</strong><small>Selected reporting window</small></div>
      <div className="ic-kpi"><span>Top waste item</span><strong>{topItems[0]?.name || "—"}</strong><small>{topItems[0] ? money(topItems[0].cost) : "No entries"}</small></div>
    </div>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2><Plus size={18}/> Record waste</h2><p>Choose a raw ingredient or a finished menu item; finished items expand through their saved BOM.</p></div></div>
      <form className="ic-form" onSubmit={save}>
        <div className="ic-fields">
          <label>Logging mode
            <select value={mode} onChange={e => { setMode(e.target.value); setItemId(""); }}>
              <option value="raw">Raw ingredient / prep batch</option>
              <option value="finished">Finished menu item · reverse BOM</option>
            </select>
          </label>
          <label>{mode === "raw" ? "Ingredient / batch" : "Finished menu item"}
            <select required value={itemId} onChange={e => setItemId(e.target.value)}>
              <option value="">Select item</option>
              {(mode === "raw" ? items.filter(x => x.recordType === "raw_material" || x.isMenuItem !== true) : menuItems).map(x =>
                <option key={x.id} value={x.id}>{x.name} · {x.unit || "recipe"}</option>
              )}
            </select>
          </label>
          <label>Quantity *
            <input type="number" required min="0.0001" step="any" value={quantity} onChange={e => setQuantity(e.target.value)}/>
          </label>
          <label>Reason code *
            <select value={reasonCode} onChange={e => setReasonCode(e.target.value)}>
              {REASONS.map(group => <optgroup key={group.group} label={group.group}>
                {group.codes.map(code => <option key={code[0]} value={code[0]}>{code[1]}</option>)}
              </optgroup>)}
            </select>
          </label>
          <label>Station / location
            <select value={station} onChange={e => setStation(e.target.value)}>{STATIONS.map(x => <option key={x}>{x}</option>)}</select>
          </label>
          {reasonCode === "staff_meal" && <label>Employee receiving meal *
            <select required value={employeeId} onChange={e => setEmployeeId(e.target.value)}>
              <option value="">Select employee</option>
              {members.map(x => <option key={x.id} value={x.id}>{x.name || x.displayName || x.email || x.id}</option>)}
            </select>
          </label>}
          <label>Order / ticket link
            <select value={orderId} onChange={e => setOrderId(e.target.value)}>
              <option value="">No linked ticket</option>
              {sales.map(x => <option key={x.id} value={x.id}>#{x.orderNumber || x.orderNo || x.id.slice(0,8)} · {x.status || "order"}</option>)}
            </select>
          </label>
          <label className="ic-wide">Notes {reasonCode === "delivery_damage" ? "· required for supplier claim" : ""}
            <textarea rows="2" value={notes} onChange={e => setNotes(e.target.value)} placeholder="What happened? Add batch / supplier / receiving details where relevant."/>
          </label>
        </div>
        {mode === "finished" && recipeLines.length > 0 && <div className="ic-hint">
          **BOM deductions:** {recipeLines.map(x => `${x.amount} ${x.ingredient?.unit || x.unit} ${x.ingredient?.name || "missing ingredient"}`).join(" · ")}
        </div>}
        <div className="ic-hint">
          <strong>Estimated loss: {money(estimate)}</strong> · {missingCost ? "Unit cost missing" : "Current average / configured unit cost"}
          {reason && <> · P&L bucket: {reason.account.replaceAll("_", " ")}</>}
          {highValue && <> · Manager approval threshold reached (₱100)</>}
        </div>
        <div className="ic-form-actions"><button className="ic-primary" disabled={busy || !itemId || !quantity || !manager}><Plus size={16}/>{busy ? "Posting…" : "Post waste & deduct stock"}</button></div>
      </form>
    </div>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2><TrendingDown size={18}/> Waste analysis</h2><p>Reason, station and employee breakdown from posted records.</p></div>
        <select value={period} onChange={e => setPeriod(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select>
      </div>
      <div className="ic-fields">
        <div><strong>Top 5 waste items</strong>{topItems.length ? topItems.map(x => <p key={x.name}>{x.name} · {money(x.cost)}</p>) : <p className="ic-empty">No waste in this period.</p>}</div>
        <div><strong>Waste by station</strong>{byStation.length ? byStation.map(x => <p key={x.name}>{x.name} · {money(x.cost)} ({x.count})</p>) : <p className="ic-empty">No station data.</p>}</div>
        <div><strong>Staff meal counts</strong>{Object.entries(mealCounts).length ? Object.entries(mealCounts).map(([id,count]) => <p key={id}>{members.find(x => x.id === id)?.name || members.find(x => x.id === id)?.displayName || id} · {count}</p>) : <p className="ic-empty">No staff meals logged.</p>}</div>
      </div>
      <p className="ic-hint"><AlertTriangle size={15}/> Staff-meal allowance caps, waste % of net sales, shift comparisons and supplier-credit posting need configured shift/allowance and accounting data; this screen does not invent those values.</p>
    </div>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2><ClipboardList size={18}/> Immutable waste history</h2><p>{records.length} entries · submitted entries are not editable here.</p></div>
        <input aria-label="Search waste history" placeholder="Search item, reason, employee, ticket…" value={search} onChange={e => setSearch(e.target.value)}/>
      </div>
      {!filteredRecords.length ? <p className="ic-empty">No matching waste entries.</p> : <div className="ic-table-wrap"><table className="ic-table">
        <thead><tr><th>Item / BOM</th><th>Qty</th><th>Reason</th><th>Station</th><th>Employee / ticket</th><th>Cost</th><th>Logged</th></tr></thead>
        <tbody>{filteredRecords.map(r => <tr key={r.id}>
          <td><strong>{r.itemName || "Inventory item"}</strong><small>{r.mode === "finished" ? "Finished item · BOM" : "Raw ingredient"}</small></td>
          <td>{r.quantity} {r.unit}</td><td>{r.reasonLabel || r.reasonCode || "—"}<small>{r.expenseAccount || ""}</small></td>
          <td>{r.station || "—"}</td><td>{r.employeeName || "—"}<small>{r.orderNumber ? "#" + r.orderNumber : ""}</small></td>
          <td>{money(r.calculatedPesoCost ?? r.estimatedCost)}</td>
          <td>{r.createdAt?.toDate ? r.createdAt.toDate().toLocaleString() : "Pending"}</td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </section>;
}
