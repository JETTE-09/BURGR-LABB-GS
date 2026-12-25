import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { requireActorUid, requirePositiveAmount } from "./recordValidation.js";

function unitCost(item) {
  const value = Number(item?.costPrice ?? item?.unitCost ?? item?.costPerUnit);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export async function publishRecipeVersion({
  db, store, itemId, lines, stockMode = "made_to_order", yieldUnit = "portion", actorUid
}) {
  assertStoreId(store);
  actorUid = requireActorUid(actorUid);
  if (!Array.isArray(lines) || !lines.length) throw new Error("Add at least one recipe component.");
  const normalized = lines.map(line => ({
    ingredientId: String(line.ingredientId || "").trim(),
    quantity: requirePositiveAmount(line.quantity, "Recipe component quantity"),
    role: String(line.role || "Core").trim()
  }));
  if (normalized.some(line => !line.ingredientId)) throw new Error("Every recipe component needs an inventory SKU.");
  if (new Set(normalized.map(line => line.ingredientId)).size !== normalized.length) {
    throw new Error("Duplicate recipe components are not allowed.");
  }
  if (normalized.some(line => line.ingredientId === itemId)) throw new Error("A recipe cannot reference itself.");

  const itemRef = doc(db, "stores", store, "inventory", itemId);
  const ingredientRefs = normalized.map(line => doc(db, "stores", store, "inventory", line.ingredientId));
  const versionRef = doc(collection(db, "stores", store, "recipeVersions"));
  const auditRef = doc(collection(db, "stores", store, "auditLogs"));

  return runTransaction(db, async tx => {
    const snaps = await Promise.all([tx.get(itemRef), ...ingredientRefs.map(ref => tx.get(ref))]);
    const itemSnap = snaps[0];
    if (!itemSnap.exists()) throw new Error("Recipe item no longer exists.");
    const item = itemSnap.data();
    if (!(item.isMenuItem === true || item.recordType === "sub_recipe")) {
      throw new Error("Selected record is no longer a finished item or sub-recipe.");
    }
    const recipe = normalized.map((line, index) => {
      const snap = snaps[index + 1];
      if (!snap.exists()) throw new Error("A selected recipe component no longer exists.");
      const ingredient = snap.data();
      if (!["raw_material", "sub_recipe"].includes(ingredient.recordType) || ingredient.active === false) {
        throw new Error("A selected component is missing or inactive.");
      }
      return {
        ingredientId: line.ingredientId,
        ingredientName: ingredient.name || "",
        quantity: line.quantity,
        unit: ingredient.unit || ingredient.baseUnit || "",
        unitCost: unitCost(ingredient),
        role: line.role
      };
    });
    const versionNumber = Number(item.recipeVersionNumber || 0) + 1;
    const snapshot = {
      itemId,
      itemName: item.name || "",
      sku: item.sku || "",
      versionNumber,
      recipe,
      stockMode: item.isMenuItem === true ? stockMode : (item.stockMode || "made_to_order"),
      yieldUnit,
      effectiveAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      createdBy: actorUid,
      previousVersionId: item.recipeVersionId || null
    };
    tx.set(versionRef, snapshot);
    tx.update(itemRef, {
      recipe,
      recipeVersionId: versionRef.id,
      recipeVersionNumber: versionNumber,
      recipeYieldUnit: yieldUnit,
      recipeUpdatedAt: serverTimestamp(),
      recipeUpdatedBy: actorUid,
      ...(item.isMenuItem === true ? { stockMode } : {}),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
    tx.set(auditRef, buildAuditRecord({
      entityType: "menu_recipe",
      entityId: itemId,
      action: "recipe_version_published",
      actorUid,
      oldValue: { recipeVersionNumber: Number(item.recipeVersionNumber || 0), recipeVersionId: item.recipeVersionId || null },
      newValue: { recipeVersionNumber: versionNumber, recipeVersionId: versionRef.id, componentCount: recipe.length },
      details: { recipeVersionId: versionRef.id, componentCount: recipe.length },
      sourceModule: "recipes",
      createdAt: serverTimestamp()
    }));
    return { versionId: versionRef.id, versionNumber, recipe };
  });
}
