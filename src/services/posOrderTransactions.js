import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid } from "./recordValidation.js";
import { calculateOrderPricing, DEFAULT_TAX_CONFIG } from "./orderPricing.js";
import { validateVoucher } from "./promotionEngine.js";

const CHANNELS = Object.freeze([
  "Dine-In", "Takeout", "Pickup", "In-House Delivery", "GrabFood", "Foodpanda"
]);

function normalizeChannel(channel) {
  const key = String(channel || "").trim().toLowerCase();
  const map = {
    "dine-in": "Dine-In",
    "dine in": "Dine-In",
    takeout: "Takeout",
    pickup: "Pickup",
    "in-house delivery": "In-House Delivery",
    "in house delivery": "In-House Delivery",
    grabfood: "GrabFood",
    foodpanda: "Foodpanda"
  };
  return map[key] || channel;
}

function channelPriceKey(channel) {
  if (channel === "Takeout" || channel === "Pickup") return "Takeout";
  if (channel === "In-House Delivery") return "In-house Delivery";
  return channel;
}

function currentMenuPrice(product, channel, now = new Date()) {
  const key = channelPriceKey(channel);
  const today = now.toISOString().slice(0, 10);
  const schedules = Array.isArray(product.priceSchedules) ? product.priceSchedules : [];
  const scheduled = schedules
    .filter(row => row?.channel === key && typeof row.effectiveDate === "string" && row.effectiveDate <= today)
    .sort((a, b) => String(b.effectiveDate).localeCompare(String(a.effectiveDate)))[0];
  const amount = Number(scheduled?.price ?? product.prices?.[key] ?? product.sellingPrice ?? product.price);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`${product.name || product.productName || "Menu item"} has no valid price for ${channel}.`);
  }
  return amount;
}

function configuredOptions(groups) {
  return (Array.isArray(groups) ? groups : []).flatMap(group =>
    (Array.isArray(group?.options) ? group.options : Array.isArray(group?.choices) ? group.choices : [])
      .map(option => ({ group, option }))
  );
}

function normalizeSelections(product, line) {
  const modifierGroups = Array.isArray(product.modifierGroups)
    ? product.modifierGroups
    : Array.isArray(product.modifiers) ? product.modifiers : [];
  const addOnGroups = Array.isArray(product.addOnGroups)
    ? product.addOnGroups
    : Array.isArray(product.addOns) ? product.addOns : [];
  const choices = line.choices && typeof line.choices === "object" ? line.choices : {};
  const extras = line.extras && typeof line.extras === "object" ? line.extras : {};
  const modifierRows = [];
  const addOnRows = [];
  let modifierDelta = 0;
  let addOnTotal = 0;

  for (const group of modifierGroups) {
    const key = String(group.id || group.name || "");
    const selected = choices[key];
    if (group.required && !selected) {
      throw new Error(`Choose a required option for ${group.name || "this item"}.`);
    }
    if (!selected) continue;
    const match = configuredOptions([group]).find(({ option }) =>
      (option.name || option.label) === (selected.name || selected.label)
    );
    if (!match) throw new Error(`An unrecognized modifier was selected for ${product.name || product.id}.`);
    const priceDelta = Number(match.option.priceDelta ?? match.option.price ?? 0);
    if (!Number.isFinite(priceDelta)) throw new Error("A configured modifier has an invalid price.");
    modifierDelta += priceDelta;
    modifierRows.push({
      group: group.name || key,
      name: match.option.name || match.option.label || "Option",
      priceDelta
    });
  }

  for (const [name, selection] of Object.entries(choices)) {
    if (!modifierGroups.some(group => String(group.id || group.name || "") === name)) {
      throw new Error("The order contains an unknown modifier group.");
    }
  }

  const availableAddOns = configuredOptions(addOnGroups);
  for (const [name, selection] of Object.entries(extras)) {
    const quantity = Number(selection?.quantity || 0);
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new Error(`Invalid add-on quantity for ${name}.`);
    }
    if (quantity === 0) continue;
    const match = availableAddOns.find(({ option }) => (option.name || option.label) === name);
    if (!match) throw new Error(`The add-on ${name} is no longer configured for ${product.name || product.id}.`);
    const price = Number(match.option.price ?? match.option.priceDelta ?? 0);
    if (!Number.isFinite(price) || price < 0) throw new Error(`The configured price for ${name} is invalid.`);
    addOnTotal += price * quantity;
    addOnRows.push({ name, quantity, price });
  }

  return {
    modifierRows,
    addOnRows,
    modifierDelta,
    addOnTotal,
    removals: Array.isArray(line.removals)
      ? line.removals.filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean)
      : [],
    notes: typeof line.kitchenNote === "string" ? line.kitchenNote.trim() : "",
    allergy: line.allergy === true
  };
}

function roundMoney(value) {
  return Number(value.toFixed(2));
}

async function flattenRecipe(transaction, db, store, recipe, cache, path = [], multiplier = 1) {
  if (!Array.isArray(recipe) || recipe.length === 0) {
    throw new Error("A made-to-order item needs a published recipe.");
  }
  const flattened = [];
  for (const line of recipe) {
    const ingredientId = String(line?.ingredientId || "").trim();
    const quantity = Number(line?.quantity);
    if (!ingredientId || !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("A recipe contains an invalid component or quantity.");
    }
    if (path.includes(ingredientId) || path.length >= 12) {
      throw new Error("A circular or excessively deep sub-recipe was detected.");
    }
    let snapshot = cache.get(ingredientId);
    if (!snapshot) {
      snapshot = await transaction.get(doc(db, "stores", store, "inventory", ingredientId));
      cache.set(ingredientId, snapshot);
    }
    if (!snapshot.exists()) throw new Error(`Recipe component no longer exists (${ingredientId}).`);
    const component = snapshot.data();
    if (component.active === false || !["raw_material", "sub_recipe"].includes(component.recordType)) {
      throw new Error(`${component.name || ingredientId} is inactive or is not a valid recipe component.`);
    }
    const componentUnit = String(component.unit || "").trim();
    const lineUnit = String(line.unit || "").trim();
    if (!componentUnit || (lineUnit && lineUnit !== componentUnit)) {
      throw new Error(`The recipe unit for ${component.name || ingredientId} does not match its inventory unit.`);
    }
    const rawCost = component.costPrice ?? component.unitCost ?? component.costPerUnit;
    const unitCost = rawCost === null || rawCost === undefined || rawCost === ""
      ? null : Number(rawCost);
    if (unitCost !== null && (!Number.isFinite(unitCost) || unitCost < 0)) {
      throw new Error(`The unit cost for ${component.name || ingredientId} is invalid.`);
    }
    const requiredQuantity = Number((multiplier * quantity).toFixed(6));
    if (component.recordType === "raw_material" || component.stockMode === "stocked") {
      flattened.push({
        ingredientId,
        ingredientName: component.name || line.ingredientName || ingredientId,
        quantity: requiredQuantity,
        unit: componentUnit,
        unitCost,
        role: line.role || "Core",
        recordType: component.recordType,
        ...(component.recordType === "sub_recipe" ? { stockMode: "stocked" } : {}),
        sourceRecipePath: [...path, ingredientId]
      });
      continue;
    }
    if (!Array.isArray(component.recipe) || component.recipe.length === 0) {
      throw new Error(`Sub-recipe ${component.name || ingredientId} has no published recipe.`);
    }
    flattened.push(...await flattenRecipe(
      transaction, db, store, component.recipe, cache, [...path, ingredientId], requiredQuantity
    ));
  }
  return flattened;
}

export async function createPosOrderTransaction({
  db, store, actorUid, cart, channel, customerName = "", guestId = "",
  tableNumber = "", queueReference = "", notes = "",
  promotionIds = [], selectedPromotionIds = [], voucherCode = ""
}) {
  assertStoreId(store);
  const actor = requireActorUid(actorUid, "A signed-in cashier");
  channel = normalizeChannel(channel);
  if (!CHANNELS.includes(channel)) throw new Error("Select a valid order channel.");
  if (!Array.isArray(cart) || cart.length === 0) throw new Error("Add at least one item before sending the order.");
  if (channel === "Dine-In" && !String(tableNumber).trim()) {
    throw new Error("Select a table for dine-in orders.");
  }

  const salesRef = doc(collection(db, "stores", store, "sales"));
  const kitchenRef = doc(db, "stores", store, "kitchen", salesRef.id);
  const productIds = [...new Set(cart.map(line => String(line?.id || "").trim()))];
  if (productIds.some(id => !id)) throw new Error("The cart contains an item without a product ID.");
  const productRefs = productIds.map(id => doc(db, "stores", store, "inventory", id));
  const guestRef = guestId ? doc(db, "stores", store, "guests", guestId) : null;
  const allPromotionIds = [...new Set([
    ...(promotionIds || []), ...(selectedPromotionIds || [])
  ].map(id => String(id || "").trim()).filter(Boolean))];
  const promotionRefs = allPromotionIds.map(id => doc(db, "stores", store, "promotions", id));
  const normalizedVoucherCode = String(voucherCode || "").trim().toUpperCase();
  const voucherRef = normalizedVoucherCode
    ? doc(db, "stores", store, "promotions", "vouchers", "records", normalizedVoucherCode)
    : null;
  const taxConfigRef = doc(db, "stores", store, "posSettings", "tax");

  return runTransaction(db, async transaction => {
    const reads = await Promise.all([
      ...productRefs.map(ref => transaction.get(ref)),
      ...(guestRef ? [transaction.get(guestRef)] : []),
      ...promotionRefs.map(ref => transaction.get(ref)),
      ...(voucherRef ? [transaction.get(voucherRef)] : []),
      transaction.get(taxConfigRef)
    ]);
    const products = new Map();
    productIds.forEach((id, index) => products.set(id, reads[index]));
    let guest = null;
    if (guestRef) {
      const guestSnapshot = reads[productRefs.length];
      if (!guestSnapshot.exists()) throw new Error("The selected customer profile no longer exists.");
      guest = guestSnapshot.data();
    }

    const evaluationTime = new Date();
    const now = serverTimestamp();
    const itemSnapshots = [];
    for (const line of cart) {
      const productId = String(line.id).trim();
      const quantity = Number(line.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new Error("Every order quantity must be a positive whole number.");
      }
      const productSnapshot = products.get(productId);
      if (!productSnapshot?.exists()) throw new Error(`Menu item no longer exists (${productId}).`);
      const product = productSnapshot.data();
      const name = product.name || product.productName || product.title || productId;
      if (product.isMenuItem !== true || product.active === false || product.outOfStock === true) {
        throw new Error(`${name} is not currently available for sale.`);
      }

      const basePrice = currentMenuPrice(product, channel, evaluationTime);
      const selections = normalizeSelections({ ...product, id: productId, name }, line);
      const unitPrice = roundMoney(basePrice + selections.modifierDelta + selections.addOnTotal);
      if (unitPrice < 0) throw new Error(`${name} has an invalid final price.`);
      const stockMode = product.stockMode === "stocked" ? "stocked" : "made_to_order";
      const recipeComponents = Array.isArray(product.recipe) ? product.recipe.map(row => ({
        ingredientId: row.ingredientId,
        ingredientName: row.ingredientName || "",
        quantity: Number(row.quantity),
        unit: row.unit || "",
        unitCost: row.unitCost ?? null,
        role: row.role || "Core"
      })) : [];
      const componentCache = new Map(products);
      const recipe = stockMode === "made_to_order"
        ? await flattenRecipe(transaction, db, store, recipeComponents, componentCache, [productId])
        : [];
      const recipeCostSnapshot = recipe.length && recipe.every(row => row.unitCost !== null)
        ? roundMoney(recipe.reduce((sum, row) => sum + row.quantity * row.unitCost, 0))
        : null;

      itemSnapshots.push({
        productId,
        id: productId,
        name,
        category: product.category || product.categoryName || "Other",
        quantity,
        price: unitPrice,
        basePrice,
        lineTotal: roundMoney(unitPrice * quantity),
        stockMode,
        recipe,
        recipeComponents,
        recipeVersionId: product.recipeVersionId || "",
        recipeVersionNumber: Number(product.recipeVersionNumber || 0),
        recipeYieldUnit: product.recipeYieldUnit || "portion",
        recipeCostSnapshot,
        taxClass: product.taxClass || product.taxStatus || product.vatStatus || null,
        modifiers: selections.modifierRows,
        addOns: selections.addOnRows,
        removals: selections.removals,
        notes: selections.notes,
        allergy: selections.allergy,
        station: product.kitchenStation || product.station || "Assembly / Expo",
        status: "new"
      });
    }

    const promotionStart = productRefs.length + (guestRef ? 1 : 0);
    const promotionSnaps = reads.slice(promotionStart, promotionStart + promotionRefs.length);
    const promotions = promotionSnaps.filter(snap => snap.exists())
      .map(snap => ({ ...snap.data(), id: snap.id }));
    const voucherIndex = promotionStart + promotionRefs.length;
    let voucher = null;
    if (voucherRef) {
      const voucherSnapshot = reads[voucherIndex];
      if (!voucherSnapshot?.exists()) throw new Error("Promo code was not found.");
      voucher = { ...voucherSnapshot.data(), id: voucherSnapshot.id };
    }
    const taxSnapshot = reads[reads.length - 1];
    const taxConfig = taxSnapshot?.exists()
      ? { ...DEFAULT_TAX_CONFIG, ...taxSnapshot.data() }
      : DEFAULT_TAX_CONFIG;

    const promotionPricing = calculateOrderPricing({
      items: itemSnapshots, promotions, selectedPromotionIds, channel,
      guestId: guestId || "", now: evaluationTime, taxConfig
    });
    const appliedPromotionIds = new Set(promotionPricing.appliedPromotions.map(p => p.id));
    const unappliedSelections = (selectedPromotionIds || [])
      .filter(id => !appliedPromotionIds.has(id));
    if (unappliedSelections.length) {
      throw new Error("A selected promotion is no longer available or no longer meets its conditions. Review the cart and try again.");
    }

    if (voucher) {
      const validation = validateVoucher(voucher, {
        subtotal: promotionPricing.netCustomerSubtotal,
        guestId: guestId || null,
        now: evaluationTime
      });
      if (!validation.valid) throw new Error(validation.reason);
      if (promotionPricing.appliedPromotions.length &&
        (!voucher.stackable || promotionPricing.appliedPromotions.some(p => !p.stackable))) {
        throw new Error("This promo code cannot be combined with the applied promotion. Remove the other promotion or use the better offer.");
      }
      const voucherPreview = calculateOrderPricing({
        items: itemSnapshots, promotions, selectedPromotionIds, voucher,
        channel, guestId: guestId || "", now: evaluationTime, taxConfig
      });
      if (voucherPreview.voucherDiscount <= 0) {
        throw new Error("Promo code does not provide a valid discount.");
      }
      transaction.update(voucherRef, {
        usedCount: Number(voucher.usedCount || 0) + 1,
        usedBy: [...(voucher.usedBy || []), ...(guestId ? [guestId] : [])],
        lastRedeemedOrderId: salesRef.id,
        lastRedeemedAt: now,
        updatedAt: now
      });
    }

    const pricing = calculateOrderPricing({
      items: itemSnapshots, promotions, selectedPromotionIds, voucher,
      channel, guestId: guestId || "", now: evaluationTime, taxConfig
    });
    const orderNumber = "BL-" + salesRef.id.slice(-8).toUpperCase();
    const metadata = buildRecordMetadata({ actorUid: actor, timestamp: now });
    const salesPayload = {
      transactionId: salesRef.id,
      storeId: store,
      orderNumber,
      items: pricing.lineItems,
      serviceType: channel,
      channel,
      customerName: guest?.name || guest?.fullName || String(customerName || "").trim(),
      guestId: guestId || "",
      guestPhone: guest?.phone || "",
      tableNumber: String(tableNumber || "").trim(),
      queueReference: String(queueReference || "").trim(),
      notes: String(notes || "").trim(),
      subtotal: pricing.subtotal,
      gross_amount: pricing.grossAmount,
      discountAmount: pricing.discountAmount,
      promoDiscount: pricing.promoDiscount,
      discount_type_id: voucher ? "promo_code" : pricing.appliedPromotions.map(p => p.id),
      discountBreakdown: pricing.discountBreakdown,
      voucherCode: voucher?.id || null,
      voucherDiscount: pricing.voucherDiscount,
      appliedPromotions: pricing.appliedPromotions,
      net_amount: pricing.netCustomerSubtotal,
      netRevenue: pricing.netRevenue,
      taxBreakdown: pricing.taxBreakdown,
      taxConfigSnapshot: pricing.taxConfigSnapshot,
      customerTaxAmount: pricing.customerTaxAmount,
      deliveryFee: pricing.deliveryFee,
      serviceCharge: pricing.serviceCharge,
      tips: pricing.tips,
      total: pricing.amountDue,
      amountDue: pricing.amountDue,
      paymentStatus: "unpaid",
      amountPaid: 0,
      amountTendered: 0,
      changeGiven: 0,
      balanceDue: pricing.amountDue,
      paymentMethod: null,
      paymentMethods: [],
      tenders: [],
      ledgerRecordId: null,
      ledgerDocumentNumber: null,
      receiptNumber: null,
      paidAt: null,
      paymentUpdatedAt: null,
      paymentUpdatedBy: null,
      promotionTimeBasis: "opened",
      promotionEvaluatedAt: evaluationTime,
      status: "new",
      actorUid: actor,
      sourceModule: "pos",
      schemaVersion: 1,
      ...metadata
    };

    transaction.set(salesRef, salesPayload);
    transaction.set(kitchenRef, { ...salesPayload, salesOrderId: salesRef.id });
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    transaction.set(auditRef, buildAuditRecord({
      action: "pos_order_created",
      entityType: "sales_order",
      entityId: salesRef.id,
      actorUid: actor,
      sourceModule: "pos",
      createdAt: now,
      details: {
        orderNumber,
        channel,
        lineCount: pricing.lineItems.length,
        quantity: pricing.lineItems.reduce((sum, item) => sum + item.quantity, 0),
        grossAmount: pricing.grossAmount,
        discountAmount: pricing.discountAmount,
        amountDue: pricing.amountDue,
        taxBreakdown: pricing.taxBreakdown
      }
    }));

    return {
      orderId: salesRef.id,
      orderNumber,
      subtotal: pricing.subtotal,
      discountAmount: pricing.discountAmount,
      taxBreakdown: pricing.taxBreakdown,
      total: pricing.amountDue,
      netRevenue: pricing.netRevenue
    };
  });
}
