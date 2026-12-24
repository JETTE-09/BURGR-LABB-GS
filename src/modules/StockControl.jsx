import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp
} from "firebase/firestore";
import { ClipboardList, RefreshCw, Search, Package, ArrowDownUp } from "lucide-react";
import { getInventoryAlerts } from "../services/inventoryAlerts";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toFixed(2);

export default function StockControl() {
  const [products, setProducts] = useState([]);
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState("count");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [reorderLevel, setReorderLevel] = useState("");
  const [query, setQuery] = useState("");
  const [movements, setMovements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    return onSnapshot(collection(db, "stores", STORE, "inventory"), snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
      setProducts(rows);
      setLoading(false);
      if (!selected && rows.length) setSelected(rows[0].id);
    }, err => {
      setError("Could not load inventory: " + err.message);
      setLoading(false);
    });
  }, []);

  const product = products.find(p => p.id === selected);

  useEffect(() => {
    if (!selected) { setMovements([]); return; }
    return onSnapshot(
      collection(db, "stores", STORE, "inventory", selected, "movements"),
      snap => setMovements(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      err => setError("Could not load movement history: " + err.message)
    );
  }, [selected]);

  const filtered = products.filter(p =>
    [p.name, p.sku, p.category].some(v =>
      String(v || "").toLowerCase().includes(query.toLowerCase())
    )
  );
  const counted = products.filter(p => typeof p.stockOnHand === "number");
  const lowStock = getInventoryAlerts(products);

  async function saveMovement(e) {
    e.preventDefault();
    setError("");
    setMessage("");
    if (!product) return setError("Select a product first.");
    if (quantity.trim() === "" || !Number.isFinite(Number(quantity)))
      return setError("Enter a valid quantity.");
    if (!reason.trim()) return setError("Enter a reason for this stock record.");

    const entered = Number(quantity);
    if (mode === "count" && entered < 0)
      return setError("Count cannot be negative.");
    if (mode === "adjust" && entered === 0)
      return setError("Adjustment must be a non-zero quantity.");

    const threshold = reorderLevel.trim() === "" ? null : Number(reorderLevel);
    if (threshold !== null && (!Number.isFinite(threshold) || threshold < 0))
      return setError("Reorder level must be zero or greater.");

    setBusy(true);
    try {
      const productRef = doc(db, "stores", STORE, "inventory", product.id);
      const movementRef = doc(collection(db, "stores", STORE, "inventory", product.id, "movements"));
      await runTransaction(db, async tx => {
        const snap = await tx.get(productRef);
        if (!snap.exists()) throw new Error("Product no longer exists.");
        const data = snap.data();
        const before = typeof data.stockOnHand === "number" ? data.stockOnHand : null;

        if (mode === "adjust" && before === null)
          throw new Error("Record an initial stocktake before making adjustments.");

        const after = mode === "count" ? entered : before + entered;
        if (after < 0) throw new Error("Stock cannot become negative.");

        const update = {
          stockOnHand: after,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser?.uid || null
        };
        if (threshold !== null) update.reorderLevel = threshold;

        tx.update(productRef, update);
        tx.set(movementRef, {
          type: mode === "count" ? "stocktake" : "adjustment",
          quantityBefore: before,
          quantityChange: before === null ? null : after - before,
          quantityAfter: after,
          enteredQuantity: entered,
          reason: reason.trim(),
          actorUid: auth.currentUser?.uid || null,
          createdAt: serverTimestamp()
        });
      });

      setMessage(mode === "count" ? "Stocktake recorded." : "Stock adjustment saved.");
      setQuantity("");
      setReason("");
      setReorderLevel("");
    } catch (err) {
      setError("Could not save stock record: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ic-workspace">
      <div className="ic-heading">
        <div>
          <div className="eyebrow">INVENTORY OPERATIONS</div>
          <h1>Stock Control</h1>
          <p className="lead">Record actual quantities, adjustments and stocktakes.</p>
        </div>
      </div>

      <div className="ic-summary">
        <div><Package/><span>Products counted</span><strong>{counted.length} / {products.length}</strong></div>
        <div><span>Low stock</span><strong>{lowStock.length}</strong></div>
        <div><span>Not yet counted</span><strong>{products.length - counted.length}</strong></div>
      </div>

      {error && <div className="ic-alert error">{error}</div>}
      {message && <div className="ic-alert success">{message}</div>}

      <div className="ic-list-panel">
        <div className="ic-list-heading">
          <div><h2>Current stock</h2><p>Balances update live from Firestore.</p></div>
          <div className="ic-search"><Search size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search products…"/></div>
        </div>
        {loading ? <p className="ic-empty">Loading stock…</p> :
          !filtered.length ? <p className="ic-empty">No products found. Add actual products in Menu & Inventory first.</p> :
          <div className="ic-table-wrap">
            <table className="ic-table">
              <thead><tr><th>Product</th><th>On hand</th><th>Reorder level</th><th>Stock status</th></tr></thead>
              <tbody>{filtered.map(p => {
                const known = typeof p.stockOnHand === "number";
                const low = known && getInventoryAlerts([p]).length > 0;
                return <tr key={p.id} className={selected === p.id ? "sc-selected" : ""} onClick={() => setSelected(p.id)}>
                  <td><strong>{p.name}</strong><small className="sc-sub">{p.sku || p.category || ""}</small></td>
                  <td>{known ? p.stockOnHand : "Not counted"}</td>
                  <td>{p.reorderLevel ?? p.minimumStock ?? p.lowStockAt ?? "Not set"}</td>
                  <td><span className={`ic-status ${!known ? "inactive" : low ? "inactive" : "active"}`}>{!known ? "Uncounted" : low ? "Low stock" : "In stock"}</span></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        }
      </div>

      {product && <div className="sc-columns">
        <form className="ic-form" onSubmit={saveMovement}>
          <div className="ic-form-heading">
            <div><h2>Record stock</h2><p><strong>{product.name}</strong> · Current balance: {typeof product.stockOnHand === "number" ? product.stockOnHand : "Not counted"}</p></div>
            <ArrowDownUp size={20}/>
          </div>
          <label className="sc-label">Record type
            <select value={mode} onChange={e => {setMode(e.target.value);setQuantity("");}}>
              <option value="count">Physical stocktake (set actual quantity)</option>
              <option value="adjust">Stock adjustment (+ receive / − remove)</option>
            </select>
          </label>
          <label className="sc-label">{mode === "count" ? "Actual quantity counted *" : "Quantity change *"}
            <input required type="number" step="any" min={mode === "count" ? "0" : undefined} value={quantity} onChange={e => setQuantity(e.target.value)} placeholder={mode === "count" ? "Enter counted quantity" : "Positive or negative quantity"}/>
          </label>
          <label className="sc-label">Reorder level (optional)
            <input type="number" min="0" step="any" value={reorderLevel} onChange={e => setReorderLevel(e.target.value)} placeholder={product.reorderLevel ?? product.minimumStock ?? product.lowStockAt ?? "Set alert threshold"}/>
          </label>
          <label className="sc-label">Reason / reference *
            <textarea required rows="2" value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Physical count, delivery received, damaged stock"/>
          </label>
          <button className="ic-primary" type="submit" disabled={busy}><RefreshCw size={16}/>{busy ? "Saving…" : "Save stock record"}</button>
        </form>

        <div className="ic-list-panel">
          <div className="ic-list-heading"><div><h2>Movement history</h2><p>{product.name}</p></div></div>
          {!movements.length ? <p className="ic-empty">No stock movements recorded for this product.</p> :
            <div className="sc-history">{movements.map(m => <div className="sc-movement" key={m.id}>
              <div><strong>{m.type === "stocktake" ? "Stocktake" : "Adjustment"}</strong><p>{m.reason}</p><small>{m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString() : "Saving timestamp…"}</small></div>
              <div className="sc-movement-value"><strong>{m.quantityAfter}</strong><small>{m.quantityChange == null ? "Initial count" : `${m.quantityChange > 0 ? "+" : ""}${m.quantityChange}`}</small></div>
            </div>)}</div>
          }
        </div>
      </div>}
    </section>
  );
}
