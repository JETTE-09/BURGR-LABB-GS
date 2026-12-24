import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import { addDoc, collection, onSnapshot, runTransaction, serverTimestamp } from "firebase/firestore";
import { ClipboardList, Plus } from "lucide-react";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toFixed(2);

export default function WasteLog() {
  const [items, setItems] = useState([]);
  const [records, setRecords] = useState([]);
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("Spoilage / expired");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => onSnapshot(
    collection(db, "stores", STORE, "inventory"),
    snap => setItems(snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a,b) => (a.name || "").localeCompare(b.name || ""))),
    err => setError("Could not load inventory: " + err.message)
  ), []);

  useEffect(() => onSnapshot(
    collection(db, "stores", STORE, "inventory", "waste", "records"),
    snap => setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a,b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
    err => setError("Could not load waste records: " + err.message)
  ), []);

  const selected = items.find(x => x.id === itemId);

  async function save(e) {
    e.preventDefault();
    setError(""); setMessage("");

    const amount = Number(quantity);
    if (!selected) return setError("Select an inventory item.");
    if (!Number.isFinite(amount) || amount <= 0)
      return setError("Enter a quantity greater than zero.");
    if (!reason.trim()) return setError("Select a waste reason.");

    setBusy(true);
    try {
      const inventoryRef = doc(db, "stores", STORE, "inventory", selected.id);
      const wasteRef = doc(collection(db, "stores", STORE, "inventory", "waste", "records"));
      const movementRef = doc(collection(
        db, "stores", STORE, "inventory", selected.id, "movements"
      ));

      await runTransaction(db, async tx => {
        const snap = await tx.get(inventoryRef);
        if (!snap.exists()) throw new Error("Inventory item no longer exists.");

        const data = snap.data();
        const before = data.stockOnHand;
        if (typeof before !== "number" || !Number.isFinite(before) || before < 0)
          throw new Error("This item has no verified stock balance. Complete a stocktake first.");
        if (amount > before)
          throw new Error("Waste quantity exceeds available stock.");

        const after = before - amount;
        const actorUid = auth.currentUser?.uid || null;
        const unitCost = data.costPrice == null ? null : Number(data.costPrice);

        tx.update(inventoryRef, {
          stockOnHand: after,
          updatedAt: serverTimestamp(),
          updatedBy: actorUid
        });

        tx.set(wasteRef, {
          itemId: selected.id,
          itemName: data.name || selected.name,
          unit: data.unit || "unit",
          quantity: amount,
          reason: reason.trim(),
          notes: notes.trim(),
          estimatedCost: Number.isFinite(unitCost) && unitCost >= 0
            ? amount * unitCost : null,
          stockBefore: before,
          stockAfter: after,
          movementId: movementRef.id,
          actorUid,
          createdAt: serverTimestamp()
        });

        tx.set(movementRef, {
          type: "waste",
          quantityBefore: before,
          quantityChange: -amount,
          quantityAfter: after,
          enteredQuantity: amount,
          reason: `Waste · ${reason.trim()}`,
          wasteRecordId: wasteRef.id,
          actorUid,
          createdAt: serverTimestamp()
        });
      });

      setQuantity("");
      setNotes("");
      setMessage("Waste recorded and deducted from stock. Matching stock movement created.");
    } catch (err) {
      setError("Could not record waste: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="ic-workspace">
    <div className="ic-heading"><div>
      <div className="eyebrow">INVENTORY CONTROL</div>
      <h1>Waste & Spoilage Log</h1>
      <p className="lead">Record discarded ingredients and products with a reason and estimated cost.</p>
    </div></div>

    {error && <div className="ic-alert error">{error}</div>}
    {message && <div className="ic-alert success">{message}</div>}

    <form className="ic-form" onSubmit={save}>
      <div className="ic-form-heading"><div>
        <h2><Plus size={18}/> Record waste</h2>
        <p>Saving waste deducts stock and records the matching movement atomically.</p>
      </div></div>
      <div className="ic-fields">
        <label>Inventory item *
          <select required value={itemId} onChange={e => setItemId(e.target.value)}>
            <option value="">Select an item</option>
            {items.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label>Quantity discarded *
          <input required type="number" min="0.0001" step="any" value={quantity}
            onChange={e => setQuantity(e.target.value)} placeholder="Quantity"/>
        </label>
        <label>Reason *
          <select value={reason} onChange={e => setReason(e.target.value)}>
            <option>Spoilage / expired</option>
            <option>Dropped / contaminated</option>
            <option>Burned / overcooked</option>
            <option>Preparation loss</option>
            <option>Staff meal</option>
            <option>Other</option>
          </select>
        </label>
        <label className="ic-wide">Notes
          <textarea rows="2" value={notes} onChange={e => setNotes(e.target.value)}
            placeholder="Optional details"/>
        </label>
      </div>
      {selected && <p className="ic-hint">Estimated value: {
        selected.costPrice == null ? "Unit cost not set" : money(Number(quantity || 0) * Number(selected.costPrice))
      }</p>}
      <div className="ic-form-actions">
        <button className="ic-primary" disabled={busy || !itemId || !quantity}>
          <Plus size={16}/>{busy ? "Saving…" : "Save waste record"}
        </button>
      </div>
    </form>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div>
        <h2><ClipboardList size={18}/> Waste history</h2>
        <p>{records.length} recorded entries</p>
      </div></div>
      {!records.length ? <p className="ic-empty">No waste entries recorded yet.</p> :
        <div className="ic-table-wrap"><table className="ic-table">
          <thead><tr><th>Item</th><th>Quantity</th><th>Reason</th><th>Est. value</th><th>Date</th><th>Notes</th></tr></thead>
          <tbody>{records.map(r => <tr key={r.id}>
            <td><strong>{r.itemName}</strong></td>
            <td>{r.quantity} {r.unit}</td>
            <td>{r.reason}</td>
            <td>{r.estimatedCost == null ? "—" : money(r.estimatedCost)}</td>
            <td>{r.createdAt?.toDate ? r.createdAt.toDate().toLocaleString() : "Pending"}</td>
            <td>{r.notes || "—"}</td>
          </tr>)}</tbody>
        </table></div>
      }
    </div>
  </section>;
}
