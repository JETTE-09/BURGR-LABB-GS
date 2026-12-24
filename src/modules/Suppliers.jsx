import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import { addDoc, collection, onSnapshot, serverTimestamp, updateDoc, doc } from "firebase/firestore";
import { Plus, Truck } from "lucide-react";

const STORE = "burgr-labb";

export default function Suppliers() {
  const [suppliers, setSuppliers] = useState([]);
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [terms, setTerms] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => onSnapshot(
    collection(db, "stores", STORE, "purchasing", "suppliers", "records"),
    snap => setSuppliers(snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a,b) => (a.name || "").localeCompare(b.name || ""))),
    err => setError("Could not load suppliers: " + err.message)
  ), []);

  async function save(e) {
    e.preventDefault();
    setError(""); setMessage("");
    if (!name.trim()) return setError("Supplier name is required.");
    setBusy(true);
    try {
      await addDoc(collection(db, "stores", STORE, "purchasing", "suppliers", "records"), {
        name: name.trim(),
        contact: contact.trim(),
        phone: phone.trim(),
        email: email.trim(),
        terms: terms.trim(),
        notes: notes.trim(),
        active: true,
        createdAt: serverTimestamp(),
        createdBy: auth.currentUser?.uid || null,
        updatedAt: serverTimestamp()
      });
      setName(""); setContact(""); setPhone(""); setEmail(""); setTerms(""); setNotes("");
      setMessage("Supplier saved.");
    } catch (err) {
      setError("Could not save supplier: " + err.message);
    } finally { setBusy(false); }
  }

  async function toggle(supplier) {
    setError(""); setMessage("");
    try {
      await updateDoc(doc(db, "stores", STORE, "purchasing", "suppliers", "records", supplier.id), {
        active: supplier.active === false,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.uid || null
      });
      setMessage(supplier.active === false ? "Supplier activated." : "Supplier deactivated.");
    } catch (err) {
      setError("Could not update supplier: " + err.message);
    }
  }

  return <section className="ic-workspace">
    <div className="ic-heading"><div>
      <div className="eyebrow">SUPPLY CHAIN</div>
      <h1>Suppliers</h1>
      <p className="lead">Maintain supplier contacts and purchasing terms.</p>
    </div></div>

    {error && <div className="ic-alert error">{error}</div>}
    {message && <div className="ic-alert success">{message}</div>}

    <form className="ic-form" onSubmit={save}>
      <div className="ic-form-heading"><div>
        <h2><Plus size={18}/> Add supplier</h2>
        <p>Enter verified supplier details.</p>
      </div></div>
      <div className="ic-fields">
        <label>Supplier / business name *
          <input required value={name} onChange={e => setName(e.target.value)} placeholder="Business name"/>
        </label>
        <label>Contact person
          <input value={contact} onChange={e => setContact(e.target.value)} placeholder="Contact name"/>
        </label>
        <label>Phone
          <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="Phone number"/>
        </label>
        <label>Email
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="Email address"/>
        </label>
        <label>Payment / delivery terms
          <input value={terms} onChange={e => setTerms(e.target.value)} placeholder="e.g. COD, 7 days"/>
        </label>
        <label>Notes
          <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes"/>
        </label>
      </div>
      <div className="ic-form-actions">
        <button className="ic-primary" type="submit" disabled={busy}>
          <Plus size={16}/>{busy ? "Saving…" : "Save supplier"}
        </button>
      </div>
    </form>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div>
        <h2><Truck size={18}/> Supplier directory</h2>
        <p>{suppliers.length} suppliers</p>
      </div></div>
      {!suppliers.length ? <p className="ic-empty">No suppliers added yet.</p> :
        <div className="ic-table-wrap"><table className="ic-table">
          <thead><tr><th>Supplier</th><th>Contact</th><th>Phone</th><th>Email</th><th>Terms</th><th>Status</th><th></th></tr></thead>
          <tbody>{suppliers.map(s => <tr key={s.id}>
            <td><strong>{s.name}</strong>{s.notes && <small className="sc-sub">{s.notes}</small>}</td>
            <td>{s.contact || "—"}</td><td>{s.phone || "—"}</td><td>{s.email || "—"}</td>
            <td>{s.terms || "—"}</td>
            <td><span className={`ic-status ${s.active === false ? "inactive" : "active"}`}>{s.active === false ? "Inactive" : "Active"}</span></td>
            <td><button type="button" className="ic-secondary" onClick={() => toggle(s)}>{s.active === false ? "Activate" : "Deactivate"}</button></td>
          </tr>)}</tbody>
        </table></div>
      }
    </div>
  </section>;
}
