import React, { useEffect, useState } from "react";
import { auth, db } from "../firebase";
import {
  addDoc, collection, doc, onSnapshot, runTransaction,
  serverTimestamp, updateDoc
} from "firebase/firestore";
import { Plus, Save, Package, ChefHat } from "lucide-react";

const STORE = "burgr-labb";
const money = n => "₱" + Number(n || 0).toFixed(2);

export default function RawMaterialsRecipes() {
  const [items, setItems] = useState([]);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("pc");
  const [cost, setCost] = useState("");
  const [opening, setOpening] = useState("");
  const [sku, setSku] = useState("");
  const [menuId, setMenuId] = useState("");
  const [stockMode, setStockMode] = useState("made_to_order");
  const [lines, setLines] = useState([]);
  const [ingredientId, setIngredientId] = useState("");
  const [recipeQty, setRecipeQty] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [showCosting, setShowCosting] = useState(false);
  const [commission, setCommission] = useState({ GrabFood: 25, Foodpanda: 25 });
  const [foodCostTarget, setFoodCostTarget] = useState(35);

  useEffect(() => onSnapshot(
    collection(db, "stores", STORE, "inventory"),
    snap => setItems(snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a,b) => (a.name || "").localeCompare(b.name || ""))),
    err => setError("Could not load inventory: " + err.message)
  ), []);

  const materials = items.filter(p => p.recordType === "raw_material");
  const recipeComponents = items.filter(p => ["raw_material", "sub_recipe"].includes(p.recordType) && p.active !== false);
  const menuProducts = items.filter(p => p.isMenuItem === true && p.active !== false);
  const selectedMenu = menuProducts.find(p => p.id === menuId);

  function chooseMenu(id) {
    setMenuId(id);
    const product = menuProducts.find(p => p.id === id);
    setStockMode(product?.stockMode === "stocked" ? "stocked" : "made_to_order");
    setLines((product?.recipe || []).map(x => ({
      ingredientId: x.ingredientId,
      quantity: String(x.quantity)
    })));
    setError("");
    setMessage("");
  }

  async function addMaterial(e) {
    e.preventDefault();
    setError(""); setMessage("");
    const label = name.trim();
    const unitCost = cost === "" ? null : Number(cost);
    const stock = Number(opening);
    if (!label) return setError("Enter the ingredient name.");
    if (!unit.trim()) return setError("Enter its stock unit.");
    if (opening === "" || !Number.isFinite(stock) || stock < 0)
      return setError("Enter the actual opening quantity.");
    if (unitCost !== null && (!Number.isFinite(unitCost) || unitCost < 0))
      return setError("Enter a valid unit cost or leave it blank.");
    setBusy(true);
    try {
      const materialRef = doc(collection(db, "stores", STORE, "inventory"));
      const movementRef = doc(collection(db, "stores", STORE, "inventory", materialRef.id, "movements"));
      await runTransaction(db, async tx => {
        tx.set(materialRef, {
          name: label,
          sku: sku.trim(),
          category: "Raw Material",
          description: "Raw material / ingredient",
          recordType: "raw_material",
          unit: unit.trim(),
          costPrice: unitCost,
          sellingPrice: 0,
          stockOnHand: stock,
          reorderLevel: null,
          isMenuItem: false,
          active: true,
          createdAt: serverTimestamp(),
          createdBy: auth.currentUser?.uid || null,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser?.uid || null
        });
        tx.set(movementRef, {
          type: "stocktake",
          quantityBefore: null,
          quantityChange: null,
          quantityAfter: stock,
          enteredQuantity: stock,
          reason: "Initial raw-material stock count",
          actorUid: auth.currentUser?.uid || null,
          createdAt: serverTimestamp()
        });
      });
      setName(""); setSku(""); setCost(""); setOpening(""); setUnit("pc");
      setMessage(`${label} added as a raw material. It will not appear in POS.`);
    } catch (err) {
      setError("Could not add raw material: " + err.message);
    } finally { setBusy(false); }
  }

  function addRecipeLine() {
    const material = recipeComponents.find(x => x.id === ingredientId);
    const qty = Number(recipeQty);
    if (!material) return setError("Select a raw material or prepared sub-recipe.");
    if (!Number.isFinite(qty) || qty <= 0) return setError("Enter a recipe quantity greater than zero.");
    if (lines.some(x => x.ingredientId === ingredientId))
      return setError("That ingredient is already in this recipe.");
    setLines([...lines, { ingredientId, quantity: qty }]);
    setIngredientId(""); setRecipeQty(""); setError("");
  }

  async function saveRecipe(e) {
    e.preventDefault();
    setError(""); setMessage("");
    if (!selectedMenu) return setError("Select a menu product.");
    if (!lines.length) return setError("Add at least one ingredient.");
    const recipe = lines.map(line => {
      const material = recipeComponents.find(x => x.id === line.ingredientId);
      return {
        ingredientId: line.ingredientId,
        ingredientName: material?.name || "",
        quantity: Number(line.quantity),
        unit: material?.unit || "",
        unitCost: material?.costPrice ?? null
      };
    });
    if (recipe.some(x => !x.ingredientName || !Number.isFinite(x.quantity) || x.quantity <= 0))
      return setError("A recipe ingredient is invalid. Please review the recipe.");
    setBusy(true);
    try {
      const menuRef = doc(db, "stores", STORE, "inventory", menuId);
      const materialRefs = lines.map(line =>
        doc(db, "stores", STORE, "inventory", line.ingredientId)
      );

      await runTransaction(db, async tx => {
        const snapshots = await Promise.all([
          tx.get(menuRef),
          ...materialRefs.map(ref => tx.get(ref))
        ]);
        const menuSnap = snapshots[0];

        if (!menuSnap.exists() || menuSnap.data().isMenuItem !== true ||
            menuSnap.data().active === false)
          throw new Error("The selected menu product is no longer active.");

        const seen = new Set();
        const verifiedRecipe = lines.map((line, index) => {
          const ingredientId = line.ingredientId;
          const quantity = Number(line.quantity);
          const materialSnap = snapshots[index + 1];

          if (seen.has(ingredientId))
            throw new Error("A recipe cannot contain duplicate ingredients.");
          seen.add(ingredientId);

          if (!materialSnap.exists() ||
              !["raw_material", "sub_recipe"].includes(materialSnap.data().recordType))
            throw new Error("A selected component is no longer a valid raw material or prep batch.");
          if (!Number.isFinite(quantity) || quantity <= 0)
            throw new Error("A recipe quantity must be greater than zero.");

          const material = materialSnap.data();
          return {
            ingredientId,
            ingredientName: material.name || "",
            quantity,
            unit: material.unit || "",
            unitCost: material.costPrice ?? null
          };
        });

        if (!["made_to_order", "stocked"].includes(stockMode))
          throw new Error("Invalid stock mode.");

        tx.update(menuRef, {
          recipe: verifiedRecipe,
          stockMode,
          recipeUpdatedAt: serverTimestamp(),
          recipeUpdatedBy: auth.currentUser?.uid || null,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser?.uid || null
        });
      });
      setMessage(`Recipe saved for ${selectedMenu.name}.`);
    } catch (err) {
      setError("Could not save recipe: " + err.message);
    } finally { setBusy(false); }
  }

  const recipeCost = lines.reduce((sum, line) => {
    const material = recipeComponents.find(x => x.id === line.ingredientId);
    if (!material || material.costPrice == null) return sum;
    return sum + Number(line.quantity) * Number(material.costPrice);
  }, 0);
  const costComplete = lines.length > 0 && lines.every(line => {
    const material = materials.find(x => x.id === line.ingredientId);
    return material && material.costPrice != null;
  });

  return <section className="ic-workspace">
    <div className="ic-heading">
      <div><div className="eyebrow">INGREDIENTS & FOOD COSTING</div>
        <h1>Recipes & Costing</h1>
        <p className="lead">Manage ingredient stock separately from finished menu products.</p>
      </div>
    </div>
    {error && <div className="ic-alert error">{error}</div>}
    {message && <div className="ic-alert success">{message}</div>}

    <div className="ic-form-actions"><button type="button" className="ic-secondary" onClick={() => setShowCosting(!showCosting)}>{showCosting ? "Hide" : "Show"} channel costing & margins</button></div>
    {showCosting && <div className="ic-list-panel"><h2>Channel costing assumptions</h2><div className="ic-fields"><label>Food cost alert %<input type="number" value={foodCostTarget} onChange={e=>setFoodCostTarget(Number(e.target.value))}/></label><label>GrabFood commission %<input type="number" value={commission.GrabFood} onChange={e=>setCommission({...commission,GrabFood:Number(e.target.value)})}/></label><label>Foodpanda commission %<input type="number" value={commission.Foodpanda} onChange={e=>setCommission({...commission,Foodpanda:Number(e.target.value)})}/></label></div><p>These are planning assumptions only; channel-specific margin reporting is the next integration step.</p></div>}
    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2><Package size={18}/> Add raw material</h2>
        <p>Ingredients are inventory-only and never appear as POS menu items.</p></div></div>
      <form className="ic-form" onSubmit={addMaterial}>
        <div className="ic-fields">
          <label>Ingredient name *<input required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Burger bun"/></label>
          <label>SKU / code<input value={sku} onChange={e => setSku(e.target.value)} placeholder="Optional"/></label>
          <label>Stock unit *<input required value={unit} onChange={e => setUnit(e.target.value)} placeholder="pc, ml, g, kg"/></label>
          <label>Unit cost (₱)<input type="number" min="0" step="0.0001" value={cost} onChange={e => setCost(e.target.value)} placeholder="Leave blank if unknown"/></label>
          <label>Opening stock *<input required type="number" min="0" step="any" value={opening} onChange={e => setOpening(e.target.value)} placeholder="Actual counted quantity"/></label>
        </div>
        <div className="ic-form-actions"><button className="ic-primary" type="submit" disabled={busy}><Plus size={16}/>{busy ? "Saving…" : "Add raw material"}</button></div>
      </form>
      <div className="ic-table-wrap"><table className="ic-table">
        <thead><tr><th>Ingredient</th><th>Unit</th><th>Unit cost</th><th>On hand</th></tr></thead>
        <tbody>{materials.map(m => <tr key={m.id}><td><strong>{m.name}</strong></td><td>{m.unit}</td><td>{m.costPrice == null ? "Not set" : money(m.costPrice)}</td><td>{typeof m.stockOnHand === "number" ? m.stockOnHand : "Not counted"}</td></tr>)}
        {!materials.length && <tr><td colSpan="4">No raw materials have been added yet.</td></tr>}</tbody>
      </table></div>
    </div>

    <div className="ic-list-panel">
      <div className="ic-list-heading"><div><h2><ChefHat size={18}/> Menu recipes</h2>
        <p>Assign ingredients and quantities to each finished menu product.</p></div></div>
      <form className="ic-form" onSubmit={saveRecipe}>
        <label>Menu product *
          <select value={menuId} onChange={e => chooseMenu(e.target.value)}>
            <option value="">Select a finished menu product</option>
            {menuProducts.map(p => <option key={p.id} value={p.id}>{p.name} · {money(p.sellingPrice ?? p.price)}</option>)}
          </select>
        </label>
        {selectedMenu && <p>Current selling price: <strong>{money(selectedMenu.sellingPrice ?? selectedMenu.price)}</strong></p>}
        {selectedMenu && <label>Inventory / production mode
          <select value={stockMode} onChange={e => setStockMode(e.target.value)}>
            <option value="made_to_order">Made to order — deduct ingredients when sold</option>
            <option value="stocked">Produced / stocked — deduct finished stock when sold</option>
          </select>
        </label>}
        <div className="pu-line-entry">
          <label>Ingredient<select value={ingredientId} onChange={e => setIngredientId(e.target.value)}>
            <option value="">Select raw material or prep batch</option>
            {recipeComponents.map(m => <option key={m.id} value={m.id}>{m.name} ({m.recordType === "sub_recipe" ? "PREP" : m.unit})</option>)}
          </select></label>
          <label>Quantity per menu item<input type="number" min="0.0001" step="any" value={recipeQty} onChange={e => setRecipeQty(e.target.value)} placeholder="e.g. 1 or 15"/></label>
          <button type="button" className="ic-secondary" onClick={addRecipeLine}>Add ingredient</button>
        </div>
        {lines.length > 0 && <div className="ic-table-wrap"><table className="ic-table">
          <thead><tr><th>Ingredient</th><th>Quantity per item</th><th>Unit</th><th>Cost</th><th></th></tr></thead>
          <tbody>{lines.map((line,i) => {
            const material = recipeComponents.find(m => m.id === line.ingredientId);
            return <tr key={line.ingredientId}><td>{material?.name || "Missing ingredient"}</td>
              <td><input type="number" min="0.0001" step="any" value={line.quantity} onChange={e => setLines(lines.map((x,j) => j === i ? {...x, quantity:e.target.value} : x))}/></td>
              <td>{material?.unit || "—"}</td>
              <td>{material?.costPrice == null ? "Not set" : money(Number(line.quantity) * Number(material.costPrice))}</td>
              <td><button type="button" className="pu-remove" onClick={() => setLines(lines.filter((_,j) => j !== i))}>Remove</button></td>
            </tr>;
          })}</tbody>
        </table></div>}
        <p>{costComplete ? <>Ingredient cost per item: <strong>{money(recipeCost)}</strong> · Gross profit before other expenses: <strong>{money(Number(selectedMenu?.sellingPrice ?? selectedMenu?.price ?? 0) - recipeCost)}</strong></> : "Food cost is incomplete until every ingredient has a unit cost."}</p>
        <div className="ic-form-actions"><button className="ic-primary" type="submit" disabled={busy || !menuId || !lines.length}><Save size={16}/>{busy ? "Saving…" : "Save recipe"}</button></div>
      </form>
    </div>
  </section>;
}
