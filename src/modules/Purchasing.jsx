import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import { addDoc, collection, doc, onSnapshot, serverTimestamp } from "firebase/firestore";
import { receivePurchaseOrderLine } from "../services/purchasingTransactions";
import { getInventoryAlerts } from "../services/inventoryAlerts";
import { Plus, Truck, ClipboardList, PackageCheck } from "lucide-react";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toFixed(2);

export default function Purchasing() {
  const [products,setProducts] = useState([]);
  const [suppliers,setSuppliers] = useState([]);
  const [orders,setOrders] = useState([]);
  const [supplierId,setSupplierId] = useState("");
  const [reference,setReference] = useState("");
  const [notes,setNotes] = useState("");
  const [lines,setLines] = useState([]);
  const [productId,setProductId] = useState("");
  const [qty,setQty] = useState("");
  const [cost,setCost] = useState("");
  const [receiveQty,setReceiveQty] = useState({});
  const [receiptIds,setReceiptIds] = useState({});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");

  useEffect(() => onSnapshot(collection(db,"stores",STORE,"inventory"),
    snap => setProducts(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.name||"").localeCompare(b.name||""))),
    err => setError("Could not load products: "+err.message)
  ),[]);

  useEffect(() => onSnapshot(collection(db,"stores",STORE,"purchasing","suppliers","records"),
    snap => setSuppliers(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.name||"").localeCompare(b.name||""))),
    err => setError("Could not load suppliers: "+err.message)
  ),[]);

  useEffect(() => onSnapshot(collection(db,"stores",STORE,"purchasing","orders","records"),
    snap => setOrders(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0))),
    err => setError("Could not load purchase orders: "+err.message)
  ),[]);

  function addLine() {
    setError("");
    const product=products.find(p=>p.id===productId);
    const q=Number(qty),c=Number(cost);
    if(!product) return setError("Select a product.");
    if(!Number.isFinite(q)||q<=0) return setError("Enter an ordered quantity greater than zero.");
    if(!Number.isFinite(c)||c<0) return setError("Enter a valid unit cost.");
    if(lines.some(l=>l.productId===productId)) return setError("This product is already on the order.");
    setLines([...lines,{productId,productName:product.name,sku:product.sku||"",orderedQty:q,receivedQty:0,unitCost:c}]);
    setProductId("");setQty("");setCost("");
  }

  async function createOrder(e) {
    e.preventDefault();setError("");setMessage("");
    const selected=suppliers.find(s=>s.id===supplierId&&s.active!==false);
    if(!selected) return setError("Select an active supplier from the supplier directory.");
    if(!lines.length) return setError("Add at least one product.");
    setBusy(true);
    try {
      const total=lines.reduce((sum,l)=>sum+l.orderedQty*l.unitCost,0);
      await addDoc(collection(db,"stores",STORE,"purchasing","orders","records"),{
        supplierId:selected.id,supplierName:selected.name,supplier:selected.name,
        reference:reference.trim(),notes:notes.trim(),lines,total,status:"ordered",
        createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||null,updatedAt:serverTimestamp()
      });
      setSupplierId("");setReference("");setNotes("");setLines([]);
      setMessage("Purchase order created and linked to the supplier.");
    } catch(err) {setError("Could not create purchase order: "+err.message);}
    finally {setBusy(false);}
  }

  async function receiveLine(order,index) {
    setError("");setMessage("");
    const line=order.lines[index];
    const key=`${order.id}_${index}`;
    const amount=Number(receiveQty[key]);
    if(!Number.isFinite(amount)||amount<=0) return setError("Enter a received quantity greater than zero.");
    if(amount>Number(line.orderedQty)-Number(line.receivedQty||0)) return setError("Received quantity exceeds the outstanding quantity.");
    if(!auth.currentUser) return setError("Your session has expired. Sign in again.");

    let receiptId=receiptIds[key];
    if(!receiptId) {
      receiptId=doc(collection(db,"stores",STORE,"purchasing","receipts","records")).id;
      setReceiptIds(v=>({...v,[key]:receiptId}));
    }
    setBusy(true);
    try {
      const result=await receivePurchaseOrderLine({
        db,store:STORE,orderId:order.id,lineIndex:index,productId:line.productId,
        quantity:amount,receiptId,actorUid:auth.currentUser.uid
      });
      setReceiveQty(v=>({...v,[key]:""}));
      setReceiptIds(v=>{const next={...v};delete next[key];return next;});
      setMessage(result.duplicate
        ?"This receipt was already processed; stock was not added again."
        :`${amount} × ${line.productName} received and added to stock.`);
    } catch(err) {setError("Could not receive stock: "+err.message);}
    finally {setBusy(false);}
  }

  const replenishmentAlerts = getInventoryAlerts(products);
  const pending=orders.filter(o=>o.status!=="received");
  const received=orders.filter(o=>o.status==="received");

  return <section className="ic-workspace">
    <div className="ic-heading"><div><div className="eyebrow">SUPPLIERS & PROCUREMENT</div><h1>Purchasing</h1><p className="lead">Create supplier-linked purchase orders and record actual deliveries.</p></div></div>
    <div className="ic-summary">
      <div><ClipboardList/><span>Total purchase orders</span><strong>{orders.length}</strong></div>
      <div><Truck/><span>Open / partial</span><strong>{pending.length}</strong></div>
      <div><PackageCheck/><span>Fully received</span><strong>{received.length}</strong></div>
    </div>
    {error&&<div className="ic-alert error">{error}</div>}
    {message&&<div className="ic-alert success">{message}</div>}

    <div className="ic-list-panel">
      <div className="ic-list-heading">
        <div><h2>Replenishment reminders</h2>
          <p>Based on current stock and configured reorder levels. Suggestions do not create orders automatically.</p>
        </div>
      </div>
      {!replenishmentAlerts.length
        ? <p className="ic-empty">No low-stock or out-of-stock items.</p>
        : <div className="ic-table-wrap"><table className="ic-table">
          <thead><tr><th>Item</th><th>On hand</th><th>Reorder level</th><th>Suggested quantity</th><th></th></tr></thead>
          <tbody>{replenishmentAlerts.map(item=><tr key={item.id}>
            <td><strong>{item.name || "Unnamed item"}</strong>
              <small className="sc-sub">{item.alertStatus === "out_of_stock" ? "Out of stock" : "Low stock"}</small>
            </td>
            <td>{item.stockOnHand} {item.unit || ""}</td>
            <td>{item.reorderThreshold ?? "Not set"}</td>
            <td>{item.suggestedQuantity == null ? "Set reorder level" : item.suggestedQuantity}</td>
            <td><button type="button" className="ic-secondary" onClick={()=>{
              setProductId(item.id);
              setQty(item.suggestedQuantity > 0 ? String(item.suggestedQuantity) : "");
              setCost(item.costPrice == null ? "" : String(item.costPrice));
              setError("");
              setMessage("Item selected. Confirm its quantity, unit cost and supplier before creating the order.");
            }}>Use item</button></td>
          </tr>)}</tbody>
        </table></div>}
    </div>

    <form className="ic-form" onSubmit={createOrder}>
      <div className="ic-form-heading"><div><h2>New purchase order</h2><p>Select a supplier already registered in the supplier directory.</p></div><Plus size={20}/></div>
      <div className="ic-fields">
        <label>Supplier *
          <select required value={supplierId} onChange={e=>setSupplierId(e.target.value)}>
            <option value="">Select an active supplier</option>
            {suppliers.filter(s=>s.active!==false).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {!suppliers.some(s=>s.active!==false)&&<small>Add an active supplier in the Suppliers section first.</small>}
        </label>
        <label>Supplier reference / PO number<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Optional reference"/></label>
        <label className="ic-wide">Notes<textarea rows="2" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Delivery terms or purchasing notes"/></label>
      </div>
      <div className="pu-line-entry">
        <label>Product<select value={productId} onChange={e=>{setProductId(e.target.value);const p=products.find(x=>x.id===e.target.value);setCost(p?.costPrice==null?"":String(p.costPrice));}}>
          <option value="">Select an inventory product</option>
          {products.filter(p=>p.active!==false).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>Order quantity<input type="number" min="0.001" step="any" value={qty} onChange={e=>setQty(e.target.value)} placeholder="Quantity"/></label>
        <label>Unit cost (₱)<input type="number" min="0" step="0.01" value={cost} onChange={e=>setCost(e.target.value)} placeholder="Cost"/></label>
        <button type="button" className="ic-secondary" onClick={addLine}>Add line</button>
      </div>
      {lines.length>0&&<div className="ic-table-wrap"><table className="ic-table">
        <thead><tr><th>Product</th><th>Quantity</th><th>Unit cost</th><th>Line total</th><th></th></tr></thead>
        <tbody>{lines.map((l,i)=><tr key={l.productId}><td>{l.productName}</td><td>{l.orderedQty}</td><td>{money(l.unitCost)}</td><td>{money(l.orderedQty*l.unitCost)}</td><td><button type="button" className="pu-remove" onClick={()=>setLines(lines.filter((_,j)=>j!==i))}>Remove</button></td></tr>)}</tbody>
      </table><div className="pu-total">Order total <strong>{money(lines.reduce((s,l)=>s+l.orderedQty*l.unitCost,0))}</strong></div></div>}
      <div className="ic-form-actions"><button className="ic-primary" type="submit" disabled={busy||!lines.length||!supplierId}>{busy?"Saving…":"Create purchase order"}</button></div>
    </form>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2>Purchase orders</h2><p>Receive deliveries against outstanding quantities. Only received quantities update inventory.</p></div></div>
      {!orders.length?<p className="ic-empty">No purchase orders recorded yet.</p>:<div className="pu-orders">
        {orders.map(order=><article className="pu-order" key={order.id}>
          <div className="pu-order-head"><div><strong>{order.supplierName||order.supplier||"Supplier"}</strong><p>{order.reference||"No supplier reference"} · {order.createdAt?.toDate?order.createdAt.toDate().toLocaleDateString():"Date pending"}</p></div>
            <div className="pu-order-total"><strong>{money(order.total)}</strong><span className={`ic-status ${order.status==="received"?"active":"inactive"}`}>{(order.status||"ordered").replaceAll("_"," ")}</span></div>
          </div>
          {order.notes&&<p className="pu-notes">{order.notes}</p>}
          <div className="ic-table-wrap"><table className="ic-table">
            <thead><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Outstanding</th><th>Receive now</th><th></th></tr></thead>
            <tbody>{(order.lines||[]).map((line,i)=>{
              const outstanding=Number(line.orderedQty)-Number(line.receivedQty||0);
              return <tr key={line.productId}><td>{line.productName}</td><td>{line.orderedQty}</td><td>{line.receivedQty||0}</td><td>{outstanding}</td>
                <td>{outstanding>0?<input className="pu-receive-input" type="number" min="0.001" max={outstanding} step="any" value={receiveQty[`${order.id}_${i}`]||""} onChange={e=>setReceiveQty(v=>({...v,[`${order.id}_${i}`]:e.target.value}))} placeholder="Qty"/>:"Complete"}</td>
                <td>{outstanding>0&&<button className="ic-secondary pu-receive" disabled={busy} onClick={()=>receiveLine(order,i)}>Receive</button>}</td>
              </tr>;
            })}</tbody>
          </table></div>
        </article>)}
      </div>}
    </div>
  </section>;
}
