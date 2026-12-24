import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import {
  addDoc, collection, onSnapshot, serverTimestamp, updateDoc, doc
} from "firebase/firestore";
import { Plus, Search, Pencil, Package, X, Save } from "lucide-react";

const STORE = "burgr-labb";
const money = value => "₱" + Number(value || 0).toFixed(2);
const emptyForm = {
  name: "", sku: "", category: "", description: "",
  sellingPrice: "", costPrice: "", isMenuItem: true, active: true
};

export default function InventoryCatalog() {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState(() => localStorage.getItem("burgr-catalog-query") || "");
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(() => {
    try { return JSON.parse(localStorage.getItem("burgr-catalog-modal") || "null")?.editing || null; }
    catch { return null; }
  });
  const [showForm, setShowForm] = useState(() => {
    try { return JSON.parse(localStorage.getItem("burgr-catalog-modal") || "null")?.open === true; }
    catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const ref = collection(db, "stores", STORE, "inventory");
    return onSnapshot(ref, snap => {
      setProducts(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setLoading(false);
    }, err => {
      setError("Could not load inventory: " + err.message);
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    localStorage.setItem("burgr-catalog-query", query);
  }, [query]);

  useEffect(() => {
    localStorage.setItem("burgr-catalog-modal", JSON.stringify({
      open: showForm,
      editing: showForm ? editing : null
    }));
  }, [showForm, editing]);

  useEffect(() => {
    if (!showForm || !editing || loading) return;
    const product = products.find(item => item.id === editing);
    if (!product) return;
    setForm({
      name: product.name || "",
      sku: product.sku || "",
      category: product.category || "",
      description: product.description || "",
      sellingPrice: String(product.sellingPrice ?? ""),
      costPrice: String(product.costPrice ?? ""),
      isMenuItem: product.isMenuItem === true,
      active: product.active !== false
    });
  }, [products, loading, showForm, editing]);

  const filtered = products.filter(p =>
    [p.name, p.sku, p.category].some(v =>
      String(v || "").toLowerCase().includes(query.toLowerCase())
    )
  );

  function startNew() {
    setEditing(null);
    setForm(emptyForm);
    setError("");
    setMessage("");
    setShowForm(true);
  }

  function startEdit(product) {
    setEditing(product.id);
    setForm({
      name: product.name || "",
      sku: product.sku || "",
      category: product.category || "",
      description: product.description || "",
      sellingPrice: String(product.sellingPrice ?? ""),
      costPrice: String(product.costPrice ?? ""),
      isMenuItem: product.isMenuItem === true,
      active: product.active !== false
    });
    setError("");
    setMessage("");
    setShowForm(true);
  }

  async function saveProduct(event) {
    event.preventDefault();
    setError("");
    setMessage("");

    const name = form.name.trim();
    const sellingPrice = Number(form.sellingPrice);
    const costPrice = form.costPrice === "" ? null : Number(form.costPrice);

    if (!name) return setError("Product name is required.");
    if (form.sellingPrice === "" || !Number.isFinite(sellingPrice) || sellingPrice < 0)
      return setError("Enter a valid selling price.");
    if (costPrice !== null && (!Number.isFinite(costPrice) || costPrice < 0))
      return setError("Enter a valid cost price.");

    setBusy(true);
    try {
      const payload = {
        name,
        sku: form.sku.trim(),
        category: form.category.trim(),
        description: form.description.trim(),
        sellingPrice,
        costPrice,
        isMenuItem: form.isMenuItem,
        active: form.active,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.uid || null
      };

      if (editing) {
        await updateDoc(doc(db, "stores", STORE, "inventory", editing), payload);
        setMessage("Product updated.");
      } else {
        await addDoc(collection(db, "stores", STORE, "inventory"), {
          ...payload,
          createdAt: serverTimestamp(),
          createdBy: auth.currentUser?.uid || null
        });
        setMessage("Product added to inventory.");
      }
      setShowForm(false);
      setEditing(null);
      setForm(emptyForm);
    } catch (err) {
      setError("Could not save product: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(product) {
    setError("");
    setMessage("");
    try {
      await updateDoc(doc(db, "stores", STORE, "inventory", product.id), {
        active: product.active === false,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.uid || null
      });
      setMessage(product.active === false ? "Product activated." : "Product deactivated.");
    } catch (err) {
      setError("Could not update product: " + err.message);
    }
  }

  return (
    <section className="ic-workspace">
      <div className="ic-heading">
        <div>
          <div className="eyebrow">PRODUCTS & MENU</div>
          <h1>Menu & Inventory</h1>
          <p className="lead">Manage your actual product catalog and POS availability.</p>
        </div>
        <button className="ic-primary" onClick={startNew}><Plus size={17}/> Add product</button>
      </div>

      <div className="ic-summary">
        <div><Package/><span>Total products</span><strong>{products.length}</strong></div>
        <div><span>Active products</span><strong>{products.filter(p => p.active !== false).length}</strong></div>
        <div><span>POS menu items</span><strong>{products.filter(p => p.active !== false && p.isMenuItem === true).length}</strong></div>
      </div>

      {error && <div className="ic-alert error">{error}</div>}
      {message && <div className="ic-alert success">{message}</div>}

      {showForm && (
        <form className="ic-form" onSubmit={saveProduct}>
          <div className="ic-form-heading">
            <div><h2>{editing ? "Edit product" : "Add product"}</h2><p>Enter details for an actual business product.</p></div>
            <button type="button" className="ic-icon-button" onClick={() => { setShowForm(false); setEditing(null); }}><X size={18}/></button>
          </div>
          <div className="ic-fields">
            <label>Product name *
              <input required value={form.name} onChange={e => setForm({...form, name:e.target.value})} placeholder="Enter product name"/>
            </label>
            <label>SKU / Product code
              <input value={form.sku} onChange={e => setForm({...form, sku:e.target.value})} placeholder="Optional code"/>
            </label>
            <label>Category
              <input value={form.category} onChange={e => setForm({...form, category:e.target.value})} placeholder="e.g. Burgers, Sides, Drinks"/>
            </label>
            <label>Selling price (₱) *
              <input required type="number" min="0" step="0.01" value={form.sellingPrice} onChange={e => setForm({...form, sellingPrice:e.target.value})} placeholder="0.00"/>
            </label>
            <label>Cost price (₱)
              <input type="number" min="0" step="0.01" value={form.costPrice} onChange={e => setForm({...form, costPrice:e.target.value})} placeholder="Optional"/>
            </label>
            <label className="ic-wide">Description
              <textarea rows="2" value={form.description} onChange={e => setForm({...form, description:e.target.value})} placeholder="Product details or preparation notes"/>
            </label>
          </div>
          <div className="ic-options">
            <label><input type="checkbox" checked={form.isMenuItem} onChange={e => setForm({...form, isMenuItem:e.target.checked})}/> Available in POS menu</label>
            <label><input type="checkbox" checked={form.active} onChange={e => setForm({...form, active:e.target.checked})}/> Active product</label>
          </div>
          <div className="ic-form-actions">
            <button type="button" className="ic-secondary" onClick={() => { setShowForm(false); setEditing(null); }}>Cancel</button>
            <button type="submit" className="ic-primary" disabled={busy}><Save size={16}/>{busy ? "Saving…" : "Save product"}</button>
          </div>
        </form>
      )}

      <div className="ic-list-panel">
        <div className="ic-list-heading">
          <div><h2>Product catalog</h2><p>Changes sync with the POS automatically.</p></div>
          <div className="ic-search"><Search size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search products…"/></div>
        </div>
        {loading ? <p className="ic-empty">Loading inventory…</p> :
          !filtered.length ? <p className="ic-empty">{products.length ? "No products match your search." : "Your inventory is empty. Add your first real product when you're ready."}</p> :
          <div className="ic-table-wrap">
            <table className="ic-table">
              <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Cost</th><th>Price</th><th>POS</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {filtered.map(product => (
                  <tr key={product.id}>
                    <td><strong>{product.name}</strong></td>
                    <td>{product.sku || "—"}</td>
                    <td>{product.category || "—"}</td>
                    <td>{product.costPrice == null ? "—" : money(product.costPrice)}</td>
                    <td>{money(product.sellingPrice ?? product.price)}</td>
                    <td>{product.isMenuItem ? "Yes" : "No"}</td>
                    <td><span className={`ic-status ${product.active === false ? "inactive" : "active"}`}>{product.active === false ? "Inactive" : "Active"}</span></td>
                    <td><div className="ic-actions">
                      <button title="Edit product" onClick={() => startEdit(product)}><Pencil size={15}/></button>
                      <button onClick={() => toggleActive(product)}>{product.active === false ? "Activate" : "Deactivate"}</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        }
      </div>
    </section>
  );
}
