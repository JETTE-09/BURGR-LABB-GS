import { collection, doc, getDocs, query, where, runTransaction, serverTimestamp } from "firebase/firestore";
import { calculateOrderPromotions } from "./promotionEngine.js";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid } from "./recordValidation.js";

const CHANNELS = Object.freeze([
  "Dine-In", "Takeout", "Pickup", "In-House Delivery", "GrabFood", "Foodpanda"
]);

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

function normalizePayment(input, total) {
  if (!input) return null;
  const type = String(input.type || "").trim().toLowerCase();
  const allowed = ["cash", "card", "gcash", "maya", "qrph", "grabfood", "foodpanda"];
  if (!allowed.includes(type)) throw new Error("Select a supported payment method.");
  const amountTendered = Number(input.amount);
  if (!Number.isFinite(amountTendered) || amountTendered <= 0) throw new Error("Enter a valid payment amount.");
  const changeDue = type === "cash" ? roundMoney(Math.max(0, amountTendered - total)) : 0;
  if (type === "cash" && amountTendered < total) throw new Error("Cash tender must cover the total due.");
  if (type !== "cash" && Math.abs(amountTendered - total) > 0.01) {
    throw new Error("Non-cash payment must exactly match the amount due.");
  }
  const referenceNumber = String(input.referenceNumber || "").trim();
  const network = String(input.network || "").trim();
  const last4 = String(input.last4 || "").trim();
  const approvalCode = String(input.approvalCode || "").trim();
  const platformOrderId = String(input.platformOrderId || "").trim();
  if (["gcash", "maya", "qrph"].includes(type) && !referenceNumber) {
    throw new Error("An e-wallet / QR Ph reference number is required.");
  }
  if (type === "card" && (!network || !/^\d{4}$/.test(last4) || !approvalCode)) {
    throw new Error("Card network, last four digits and approval code are required.");
  }
  if (["grabfood", "foodpanda"].includes(type) && !platformOrderId) {
    throw new Error("The delivery platform order reference is required.");
  }
  return {
    type,
    amountTendered: roundMoney(amountTendered),
    amountApplied: roundMoney(total),
    changeDue,
    referenceNumber: referenceNumber || null,
    network: network || null,
    last4: last4 || null,
    approvalCode: approvalCode || null,
    platformOrderId: platformOrderId || null
  };
}

export async function createPosOrderTransaction({
  db, store, actorUid, cart, channel, customerName = "", guestId = "",
  tableNumber = "", queueReference = "", payment = null
}) {
  assertStoreId(store);
  const actor = requireActorUid(actorUid, "A signed-in cashier");
  if (!CHANNELS.includes(channel)) throw new Error("Select a valid order channel.");
  if (!Array.isArray(cart) || cart.length === 0) throw new Error("Add at least one item before sending the order.");
  if (channel === "Dine-In" && !String(tableNumber).trim()) {
    throw new Error("Select a table for dine-in orders.");
  }

  const salesRef = doc(collection(db, "stores", store, "sales"));
  const kitchenRef = doc(db, "stores", store, "kitchen", salesRef.id);
  const paymentRef = payment
    ? doc(collection(db, "stores", store, "sales", salesRef.id, "payments"))
    : null;
  const productIds = [...new Set(cart.map(line => String(line?.id || "").trim()))];
  if (productIds.some(id => !id)) throw new Error("The cart contains an item without a product ID.");
  const productRefs = productIds.map(id => doc(db, "stores", store, "inventory", id));
  const guestRef = guestId ? doc(db, "stores", store, "guests", guestId) : null;
  const activePromotionsQuery = query(
    collection(db, "stores", store, "promotions"),
    where("status", "==", "active")
  );
  const promotionCandidates = await getDocs(activePromotionsQuery);
  const promotionRefs = promotionCandidates.docs.map(snapshot => snapshot.ref);
  const ledgerRef = payment
    ? doc(db, "stores", store, "finance", "salesLedger", "records", salesRef.id)
    : null;
  const ledgerCounterRef = payment
    ? doc(db, "stores", store, "finance", "documentCounters", "records", "salesInvoice")
    : null;
  // Validate tender fields before shift lookup so actionable payment errors are not masked by shift state.
  if (payment) normalizePayment(payment, Number(payment.amount));
  let cashShiftRef = null;
  let terminalId = null;
  if (payment) {
    const shifts = await getDocs(query(
      collection(db, "stores", store, "finance", "cashSessions", "records"),
      where("cashierUid", "==", actor)
    ));
    const owned = shifts.docs.filter(snapshot => snapshot.data().status === "open");
    if (owned.length !== 1) {
      throw new Error(owned.length
        ? "More than one active cashier shift is assigned to this cashier. Resolve the shift conflict in Cash Management."
        : "Paid checkout requires one open cashier shift assigned to the signed-in cashier. Open the appropriate terminal shift in Cash Management first.");
    }
    cashShiftRef = owned[0].ref;
    terminalId = String(owned[0].data().terminalId || "").trim();
    if (!terminalId) {
      throw new Error("The active cashier shift has no terminal assignment. Correct it in Cash Management before taking payment.");
    }
  }

  return runTransaction(db, async transaction => {
    const snapshots = await Promise.all([
      ...productRefs.map(ref => transaction.get(ref)),
      ...(guestRef ? [transaction.get(guestRef)] : []),
      ...(cashShiftRef ? [transaction.get(cashShiftRef)] : []),
      ...(ledgerCounterRef ? [transaction.get(ledgerCounterRef)] : [])
    ]);
    const products = new Map();
    productIds.forEach((id, index) => products.set(id, snapshots[index]));
    let guest = null;
    if (guestRef) {
      const guestSnapshot = snapshots[productRefs.length];
      if (!guestSnapshot.exists()) throw new Error("The selected customer profile no longer exists.");
      guest = guestSnapshot.data();
    }

    const recipeIngredientIds = [...new Set(cart.flatMap(line => {
      const product = products.get(String(line?.id || "").trim());
      if (!product?.exists()) return [];
      const data = product.data();
      return data.stockMode === "stocked" ? [] :
        (Array.isArray(data.recipe) ? data.recipe : [])
          .map(row => String(row?.ingredientId || "").trim()).filter(Boolean);
    }))];
    const ingredientRefs = recipeIngredientIds.map(id =>
      doc(db, "stores", store, "inventory", id)
    );
    const ingredientSnapshots = ingredientRefs.length
      ? await Promise.all(ingredientRefs.map(ref => transaction.get(ref))) : [];
    const ingredients = new Map();
    recipeIngredientIds.forEach((id, index) => ingredients.set(id, ingredientSnapshots[index]));

    const promotionSnapshots = promotionRefs.length
      ? await Promise.all(promotionRefs.map(ref => transaction.get(ref))) : [];
    const cashShiftSnapshot = cashShiftRef ? snapshots[productRefs.length + (guestRef ? 1 : 0)] : null;
    const ledgerIndex = productRefs.length + (guestRef ? 1 : 0) + (cashShiftRef ? 1 : 0);
    const ledgerCounterSnapshot = ledgerCounterRef ? snapshots[ledgerIndex] : null;
    if (cashShiftSnapshot && (!cashShiftSnapshot.exists() ||
        cashShiftSnapshot.data().status !== "open" ||
        cashShiftSnapshot.data().terminalId !== terminalId ||
        cashShiftSnapshot.data().cashierUid !== actor)) {
      throw new Error("The cashier shift changed before checkout. Reopen Cash Management and try again."); 
    }
    const activePromotions = promotionSnapshots
      .filter(snapshot => snapshot.exists() && snapshot.data().status === "active")
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));

    const now = serverTimestamp();
    const itemSnapshots = cart.map(line => {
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

      const basePrice = currentMenuPrice(product, channel);
      const selections = normalizeSelections({ ...product, id: productId, name }, line);
      const unitPrice = roundMoney(basePrice + selections.modifierDelta + selections.addOnTotal);
      if (unitPrice < 0) throw new Error(`${name} has an invalid final price.`);
      const stockMode = product.stockMode === "stocked" ? "stocked" : "made_to_order";
      const recipe = Array.isArray(product.recipe) ? product.recipe.map(row => {
        const ingredientId = String(row?.ingredientId || "").trim();
        const quantity = Number(row?.quantity);
        const ingredientSnapshot = ingredients.get(ingredientId);
        if (stockMode !== "made_to_order") return null;
        if (!ingredientId || !Number.isFinite(quantity) || quantity <= 0) {
          throw new Error(`${name} needs a valid recipe before it can be ordered.`);
        }
        if (!ingredientSnapshot?.exists()) {
          throw new Error(`${name} recipe ingredient is missing from inventory (${ingredientId}).`);
        }
        const ingredient = ingredientSnapshot.data();
        if (ingredient.recordType !== "raw_material") {
          throw new Error(`${ingredient.name || ingredientId} is not registered as a raw material.`);
        }
        const canonicalUnit = String(ingredient.unit || "").trim();
        const recipeUnit = String(row.unit || "").trim();
        if (!canonicalUnit) {
          throw new Error(`${ingredient.name || ingredientId} needs an inventory unit before it can be used in a recipe.`);
        }
        if (recipeUnit && recipeUnit.toLowerCase() !== canonicalUnit.toLowerCase()) {
          throw new Error(`Recipe unit for ${ingredient.name || ingredientId} does not match its inventory unit (${canonicalUnit}).`);
        }
        if (typeof ingredient.stockOnHand !== "number" ||
            !Number.isFinite(ingredient.stockOnHand) || ingredient.stockOnHand < 0) {
          throw new Error(`${ingredient.name || ingredientId} needs a valid counted stock balance.`);
        }
        return {
          ingredientId,
          ingredientName: ingredient.name || ingredientId,
          quantity,
          unit: canonicalUnit,
          unitCost: row.unitCost ?? null
        };
      }).filter(Boolean) : [];
      if (stockMode === "made_to_order" && recipe.length === 0) {
        throw new Error(`${name} needs a valid recipe before it can be ordered.`);
      }

      return {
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
        modifiers: selections.modifierRows,
        addOns: selections.addOnRows,
        removals: selections.removals,
        notes: selections.notes,
        allergy: selections.allergy,
        station: product.kitchenStation || product.station || "Assembly / Expo",
        status: "new"
      };
    });

    const subtotal = roundMoney(itemSnapshots.reduce((sum, item) => sum + item.lineTotal, 0));
    const promotionResult = calculateOrderPromotions(
      subtotal,
      activePromotions,
      [],
      new Date(),
      { channel, items: itemSnapshots }
    );
    const discountAmount = roundMoney(promotionResult.discountAmount);
    const total = roundMoney(Math.max(0, subtotal - discountAmount));
    const paymentData = normalizePayment(payment, total);
    const orderNumber = "BL-" + salesRef.id.slice(-8).toUpperCase();
    const metadata = buildRecordMetadata({ actorUid: actor, timestamp: now });
    const salesPayload = {
      transactionId: salesRef.id,
      orderNumber,
      items: itemSnapshots,
      serviceType: channel,
      channel,
      customerName: guest?.name || guest?.fullName || String(customerName || "").trim(),
      guestId: guestId || "",
      guestPhone: guest?.phone || "",
      tableNumber: String(tableNumber || "").trim(),
      queueReference: String(queueReference || "").trim(),
      notes: "",
      subtotal,
      gross_amount: subtotal,
      discountAmount,
      discount_type_id: null,
      voucherCode: null,
      voucherDiscount: 0,
      appliedPromotions: promotionResult.appliedPromotions,
      total,
      net_amount: total,
      taxBreakdown: { status: "not_configured", amount: null },
      paymentStatus: paymentData ? "paid" : "unpaid",
      paidAmount: paymentData ? total : 0,
      balanceDue: paymentData ? 0 : total,
      paymentMethod: paymentData?.type || null,
      lastPaymentId: paymentRef?.id || null,
      paidAt: paymentData ? now : null,
      promotionTimeBasis: "opened",
      promotionEvaluatedAt: now,
      status: "new",
      actorUid: actor,
      sourceModule: "pos",
      ...metadata
    };

    transaction.set(salesRef, salesPayload);
    transaction.set(kitchenRef, { ...salesPayload, salesOrderId: salesRef.id });
    if (paymentData && paymentRef) {
      transaction.set(paymentRef, {
        paymentId: paymentRef.id,
        salesOrderId: salesRef.id,
        orderNumber,
        ...paymentData,
        status: "captured",
        actorUid: actor,
        sourceModule: "pos",
        ...buildRecordMetadata({ actorUid: actor, timestamp: now })
      });
    }
    if (paymentData && ledgerRef && ledgerCounterRef) {
      const tenderType = paymentData.type;
      const tenderAmount = total;
      const counter = Number(ledgerCounterSnapshot?.data()?.lastNumber || 0) + 1;
      const ledgerLines = itemSnapshots.map(item => {
        const modifiers = [
          ...(item.modifiers || []).map(modifier => ({
            name: String(modifier.name || ""),
            price: roundMoney(Number(modifier.priceDelta ?? modifier.price ?? 0))
          })),
          ...(item.addOns || []).map(addOn => ({
            name: String(addOn.name || "Add-on"),
            price: roundMoney(Number(addOn.price || 0) * Number(addOn.quantity || 0))
          }))
        ];
        const modifierPrice = roundMoney(modifiers.reduce((sum, modifier) => sum + modifier.price, 0));
        const baseUnitPrice = roundMoney(Number(item.basePrice ?? item.price ?? 0));
        const recipeCost = (item.recipe || []).reduce((sum, part) =>
          sum + Number(part.quantity || 0) * Number(part.unitCost || 0), 0);
        const cogsComplete = Array.isArray(item.recipe) && item.recipe.length > 0 &&
          item.recipe.every(part => part.unitCost !== undefined && part.unitCost !== null &&
            Number.isFinite(Number(part.unitCost)) && Number(part.unitCost) >= 0);
        return {
          productId: item.productId || null,
          name: item.name,
          quantity: item.quantity,
          unitPrice: baseUnitPrice,
          modifierPrice,
          unitCogs: cogsComplete ? roundMoney(recipeCost) : null,
          lineGross: roundMoney(item.quantity * (baseUnitPrice + modifierPrice)),
          modifiers,
          recipeCostBasis: (item.recipe || []).map(part => ({
            ingredientId: part.ingredientId || null,
            ingredientName: String(part.ingredientName || ""),
            quantity: Number(part.quantity || 0),
            unitCost: Number(part.unitCost || 0),
            unit: part.unit || null
          }))
        };
      });
      const grossSales = roundMoney(ledgerLines.reduce((sum, line) => sum + line.lineGross, 0));
      const totalCogs = ledgerLines.every(line => line.unitCogs !== null)
        ? roundMoney(ledgerLines.reduce((sum, line) => sum + line.unitCogs * line.quantity, 0))
        : null;
      const tender = {
        type: tenderType,
        amount: tenderAmount,
        feeAmount: 0,
        netExpectedPayout: tenderAmount,
        referenceNumber: paymentData.referenceNumber || null,
        network: paymentData.network || null,
        last4: paymentData.last4 || null,
        approvalCode: paymentData.approvalCode || null,
        platformOrderId: paymentData.platformOrderId || null,
        terminalId,
        accountId: null
      };
      transaction.set(ledgerRef, {
        transactionId: salesRef.id,
        sourceSaleId: salesRef.id,
        ledgerDocumentNumber: "BL-" + String(counter).padStart(8, "0"),
        documentSequence: counter,
        documentType: "internal_sales_record",
        terminalId,
        shiftId: cashShiftRef?.id || null,
        zCounter: null,
        openedAt: now,
        paidAt: now,
        cashierId: actor,
        serverId: actor,
        tableId: String(tableNumber || "").trim() || null,
        customerId: guestId || null,
        customerName: guest?.name || guest?.fullName || String(customerName || "").trim() || null,
        status: "completed",
        channel,
        lines: ledgerLines,
        grossSales,
        promoDiscount: discountAmount,
        statutoryDiscount: 0,
        netSales: total,
        deliveryFee: 0,
        serviceCharge: 0,
        tips: 0,
        amountDue: total,
        taxBreakdown: { status: "not_configured", amount: null },
        discounts: { promo: discountAmount, statutory: 0 },
        totalCogs,
        cogsComplete: totalCogs !== null,
        grossProfit: totalCogs !== null ? roundMoney(total - totalCogs) : null,
        tenders: [tender],
        tenderTotal: tenderAmount,
        grossTender: tenderAmount,
        merchantFees: 0,
        netExpectedPayout: tenderAmount,
        businessDate: new Date().toISOString().slice(0, 10),
        sourceModule: "pos",
        schemaVersion: 1,
        correctionOf: null,
        ...buildRecordMetadata({ actorUid: actor, timestamp: now })
      });
      transaction.set(ledgerCounterRef, {
        lastNumber: counter,
        updatedAt: now,
        updatedBy: actor
      }, { merge: true });
      if (cashShiftRef && cashShiftSnapshot && tenderType === "cash") {
        transaction.update(cashShiftRef, {
          cashSales: roundMoney((Number(cashShiftSnapshot.data().cashSales) || 0) + tenderAmount),
          lastPosSaleId: salesRef.id,
          updatedAt: now,
          updatedBy: actor
        });
      }
    }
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
        lineCount: itemSnapshots.length,
        quantity: itemSnapshots.reduce((sum, item) => sum + item.quantity, 0),
        subtotal,
        discountAmount,
        total,
        paymentStatus: paymentData ? "paid" : "unpaid",
        paymentMethod: paymentData?.type || null,
        ledgerPosted: !!paymentData
      }
    }));

    return { orderId: salesRef.id, orderNumber, subtotal, discountAmount, total, paymentStatus: paymentData ? "paid" : "unpaid", changeDue: paymentData?.changeDue || 0 };
  });
}
