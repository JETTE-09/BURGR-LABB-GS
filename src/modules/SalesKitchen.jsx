import React, { useEffect, useMemo, useRef, useState } from "react";
import "./sales-kitchen-layout.css";
import { auth, db } from "../firebase";
import { notifyCompletedOrder } from "../services/customerPush.js";
import { STORE_ID, STORE_ROOT } from "../config/store";
import {
  collection, doc, onSnapshot, query, where, writeBatch, serverTimestamp, runTransaction, updateDoc
} from "firebase/firestore";
import { prepareLoyaltyReward, applyLoyaltyReward } from "../services/loyaltyTransaction.js";
import { DEFAULT_LOYALTY_CONFIG } from "../services/loyaltyRewards.js";
import { buildReservationOrderLink } from "../services/reservationOrderLink.js";
import { createPosSplitCheckPlan } from "../services/posSplitCheckTransactions.js";
import { settlePosSplitCheckPayment } from "../services/posSplitCheckPaymentTransactions.js";
import { calculatePosProductAvailability } from "../services/posOrderDomain.js";
import { calculateOrderPromotions, isPromotionEligible, validateVoucher, calculateVoucherDiscount } from "../services/promotionEngine.js";
import {
  Plus, Minus, ShoppingBag, ChefHat, Clock3, CheckCircle2,
  RefreshCw, ClipboardList, Search
} from "lucide-react";

const STORE = STORE_ID;
const money = n => "₱" + Number(n || 0).toFixed(2);
const timeOf = value => value?.toDate
  ? value.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  : "Just now";

export default function SalesKitchen({ initialView = 'pos' }) {
  const [cart, setCart] = useState([]);
  const [parkedOrders, setParkedOrders] = useState(() => { try { return JSON.parse(localStorage.getItem('burgr-pos-parked') || '[]'); } catch { return []; } });
  const [selectedComboItem, setSelectedComboItem] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [show86, setShow86] = useState(false);
  const [reservationId, setReservationId] = useState(() => new URLSearchParams(window.location.search).get("reservationId") || "");
  const [reservationTableId, setReservationTableId] = useState(() => new URLSearchParams(window.location.search).get("tableId") || "");
  const [service, setService] = useState("Dine-in");
  const [customer, setCustomer] = useState(() => new URLSearchParams(window.location.search).get("customerName") || "");
  const [selectedGuestId, setSelectedGuestId] = useState(() => new URLSearchParams(window.location.search).get("guestId") || "");
  const [guests, setGuests] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [loyaltyConfig, setLoyaltyConfig] = useState(DEFAULT_LOYALTY_CONFIG);
  const [selectedPromotionIds, setSelectedPromotionIds] = useState([]);
  const [voucherCode, setVoucherCode] = useState("");
  const [table, setTable] = useState(() => new URLSearchParams(window.location.search).get("table") || "");
  const [notes, setNotes] = useState("");
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [inventoryItems, setInventoryItems] = useState([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [tickets, setTickets] = useState([]);
  const [view, setView] = useState(initialView);
  useEffect(() => { setView(initialView); }, [initialView]);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [busy, setBusy] = useState(false);
  const batchProcessingRef = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [prepTasks, setPrepTasks] = useState([]);
  const [prepTaskName, setPrepTaskName] = useState("");
  const [prepTaskQty, setPrepTaskQty] = useState("1");
  const [batchName, setBatchName] = useState("");
  const [batchPlanned, setBatchPlanned] = useState("");
  const [batchActual, setBatchActual] = useState("");
  const [batchType, setBatchType] = useState("raw_material");
  const [batchOutputId, setBatchOutputId] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("all");
  const [splitOrder, setSplitOrder] = useState(null);
  const [splitPlan, setSplitPlan] = useState(null);
  const [splitChecks, setSplitChecks] = useState([]);
  const [splitPayments, setSplitPayments] = useState([]);
  const [splitAllocations, setSplitAllocations] = useState({});
  const [splitPaymentAmounts, setSplitPaymentAmounts] = useState({});
  const [splitPaymentType, setSplitPaymentType] = useState("cash");
  const [splitCashTendered, setSplitCashTendered] = useState("");
  const [splitReference, setSplitReference] = useState("");
  const [splitCardNetwork, setSplitCardNetwork] = useState("visa");
  const [splitCardLast4, setSplitCardLast4] = useState("");
  const [splitCardApproval, setSplitCardApproval] = useState("");
  const [splitPlatformOrderId, setSplitPlatformOrderId] = useState("");
  const [cashSessions, setCashSessions] = useState([]);
  const [selectedCashShiftId, setSelectedCashShiftId] = useState("");

  useEffect(() => {
    const salesRef = collection(db, "stores", STORE, "sales");
    const kitchenRef = collection(db, "stores", STORE, "kitchen");
    const stopSales = onSnapshot(salesRef, snap => {
      setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0)));
    }, err => setError("Sales access error: " + err.message));
    const stopKitchen = onSnapshot(kitchenRef, snap => {
      setTickets(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0)));
    }, err => setError("Kitchen access error: " + err.message));
    const stopGuests = onSnapshot(
      collection(db, "stores", STORE, "guests"),
      snap => setGuests(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      () => setGuests([])
    );
    const stopLoyaltyConfig = onSnapshot(doc(db, "stores", STORE, "loyalty", "settings"), snap => {
      setLoyaltyConfig({ ...DEFAULT_LOYALTY_CONFIG, ...(snap.exists() ? snap.data() : {}) });
    }, err => setError("Loyalty settings access error: " + err.message));
    const stopPromotions = onSnapshot(
      collection(db, "stores", STORE, "promotions"),
      snap => setPromotions(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      err => setError("Promotion access error: " + err.message)
    );
    const inventoryRef = collection(db, "stores", STORE, "inventory");
    const stopInventory = onSnapshot(inventoryRef, snap => {
      const all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setInventoryItems(all);
      const materialById = new Map(all.filter(x => x.recordType === "raw_material").map(x => [x.id, x]));
      const catalog = all.map(data => {
        const name = data.name || data.productName || data.title;
        const price = Number(data.sellingPrice ?? data.price);
        if (data.isMenuItem !== true || data.active === false ||
            !name || !Number.isFinite(price) || price < 0) return null;
        const availability = calculatePosProductAvailability(data, all);
        const available = availability.available;
        return {
          id: data.id, name, price,
          category: data.category || data.categoryName || "Other",
          recipe: data.recipe || [],
          outOfStock: data.outOfStock === true,
          availabilityReason: availability.reason,
          comboUpgradeProductId: data.comboUpgradeProductId || data.comboProductId || null,
          stockMode: data.stockMode === "stocked" ? "stocked" : "made_to_order",
          available
        };
      }).filter(Boolean);
      setProducts(catalog);
      setProductsLoading(false);
    }, err => {
      setProductsLoading(false);
      setError("Inventory access error: " + err.message);
    });
    return () => { stopSales(); stopKitchen(); stopInventory(); stopGuests(); stopPromotions(); stopLoyaltyConfig(); };
  }, []);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      setCashSessions([]);
      return undefined;
    }
    const sessionsQuery = query(
      collection(db, "stores", STORE, "finance", "cashSessions", "records"),
      where("cashierUid", "==", uid)
    );
    return onSnapshot(sessionsQuery, snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(row => row.cashierUid === uid && row.status === "open" && row.terminalId);
      setCashSessions(rows);
      setSelectedCashShiftId(current => rows.some(row => row.id === current)
        ? current : (rows.length === 1 ? rows[0].id : ""));
    }, err => {
      setCashSessions([]);
      setError("Cashier shift lookup error: " + err.message);
    });
  }, []);

  useEffect(() => {
    if (!splitOrder?.id) {
      setSplitPlan(null);
      setSplitChecks([]);
      setSplitPayments([]);
      return undefined;
    }
    const planRef = doc(db, "stores", STORE, "sales", splitOrder.id, "splitCheckPlans", "current");
    const checksRef = collection(db, "stores", STORE, "sales", splitOrder.id, "splitChecks");
    const paymentsRef = collection(db, "stores", STORE, "sales", splitOrder.id, "payments");
    const stopPlan = onSnapshot(planRef, snap => setSplitPlan(snap.exists() ? { id: snap.id, ...snap.data() } : null),
      err => setError("Split-check plan access error: " + err.message));
    const stopChecks = onSnapshot(checksRef, snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => a.checkId.localeCompare(b.checkId));
      setSplitChecks(rows);
      setSplitPaymentAmounts(current => Object.keys(current).length
        ? current
        : Object.fromEntries(rows.map(row => [row.checkId, Number(row.balanceDue || 0)])));
    }, err => setError("Split-check access error: " + err.message));
    const stopPayments = onSnapshot(paymentsRef, snap => {
      setSplitPayments(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0)));
    }, err => setError("Payment history access error: " + err.message));
    return () => { stopPlan(); stopChecks(); stopPayments(); };
  }, [splitOrder?.id]);

  useEffect(() => {
    const ref = collection(db, "stores", STORE, "prepTasks");
    return onSnapshot(ref, snap => {
      setPrepTasks(snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0)));
    }, err => setError("Prep task access error: " + err.message));
  }, []);

  const channelPrice = (product, orderType) => {
    const key = orderType === "Takeaway" || orderType === "Pickup" ? "Takeout" : orderType === "Delivery" ? "In-house Delivery" : orderType;
    const today = new Date().toISOString().slice(0, 10);
    const scheduled = (product.priceSchedules || []).filter(x => x.channel === key && x.effectiveDate && x.effectiveDate <= today).sort((a,b) => String(b.effectiveDate).localeCompare(String(a.effectiveDate)))[0];
    return Number(scheduled?.price ?? product.prices?.[key] ?? product.sellingPrice ?? product.price ?? 0);
  };

  useEffect(() => { try { localStorage.setItem('burgr-pos-parked', JSON.stringify(parkedOrders)); } catch {} }, [parkedOrders]);

  function parkCurrentOrder() {
    if (!cart.length) return setError('Add items before parking this order.');
    const parked = { id: `park-${Date.now()}`, cart, service, customer, selectedGuestId, table, notes, parkedAt: new Date().toISOString() };
    setParkedOrders(current => [parked, ...current]);
    setCart([]); setCustomer(''); setSelectedGuestId(''); setTable(''); setNotes('');
    setMessage('Order parked on this terminal.');
  }

  function resumeParkedOrder(id) {
    if (cart.length && !window.confirm('Replace the current cart with the parked order? Park the current cart first if you need it.')) return;
    const parked = parkedOrders.find(x => x.id === id);
    if (!parked) return;
    setCart(parked.cart || []); setService(parked.service || 'Dine-in'); setCustomer(parked.customer || '');
    setSelectedGuestId(parked.selectedGuestId || ''); setTable(parked.table || ''); setNotes(parked.notes || '');
    setParkedOrders(current => current.filter(x => x.id !== id));
  }

  function upgradeToCombo(item) {
    const combo = products.find(p => p.id === item.comboUpgradeProductId);
    if (!combo || combo.available === 0) return setError('The configured combo is not currently available.');
    setCart(current => current.map(line => line.id === item.id
      ? { ...combo, price: channelPrice(combo, service), quantity: line.quantity } : line));
    setMessage(`${item.name} converted to ${combo.name}.`);
  }

  const total = useMemo(
    () => cart.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [cart]
  );

  const eligibleManualPromotions = useMemo(
    () => promotions.filter(p =>
      ["manual", "both"].includes(p.applicationMode) &&
      isPromotionEligible(p, total, new Date(), { channel: service, orderType: service, items: cart })
    ),
    [promotions, total]
  );
  const promotionPreview = useMemo(
    () => calculateOrderPromotions(total, promotions, selectedPromotionIds, new Date(), { channel: service, orderType: service, items: cart }),
    [total, promotions, selectedPromotionIds, service, cart]
  );

  function changeItem(product, amount) {
    setCart(current => {
      const found = current.find(item => item.id === product.id);
      const nextQuantity = (found?.quantity || 0) + amount;
      if (amount > 0 && product.available !== null && nextQuantity > product.available) {
        setError(`Insufficient ingredients for ${product.name}. Maximum currently available: ${product.available}.`);
        return current;
      }
      setError("");
      if (!found && amount > 0) return [...current, { ...product, price: channelPrice(product, service), quantity: 1 }];
      return current.map(item => item.id === product.id
        ? { ...item, quantity: item.quantity + amount } : item
      ).filter(item => item.quantity > 0);
    });
  }

  async function placeOrder() {
    if (!cart.length) return setError("Add at least one item before placing an order.");
    if (service === "Dine-in" && !table.trim()) return setError("Enter a table number for dine-in orders.");
    const user = auth.currentUser;
    if (!user) return setError("Your session has expired. Please sign in again.");

    const requested = new Map();
    for (const item of cart) {
      const qty = Number(item.quantity);
      if (!item.id || !Number.isInteger(qty) || qty <= 0)
        return setError("The cart contains an invalid product or quantity.");
      requested.set(item.id, (requested.get(item.id) || 0) + qty);
    }

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const salesRef = doc(collection(db, "stores", STORE, "sales"));
      const kitchenRef = doc(db, "stores", STORE, "kitchen", salesRef.id);
      const entries = [...requested.entries()];
      const menuRefs = entries.map(([id]) =>
        doc(db, "stores", STORE, "inventory", id)
      );
      const guestRef = selectedGuestId
        ? doc(db, "stores", STORE, "guests", selectedGuestId)
        : null;
      const promotionRefs = promotions.map(p =>
        doc(db, "stores", STORE, "promotions", p.id)
      );
      const normalizedVoucherCode = voucherCode.trim().toUpperCase();
      const voucherRef = normalizedVoucherCode
        ? doc(db, "stores", STORE, "promotions", "vouchers", "records", normalizedVoucherCode)
        : null;
      const reservationRef = reservationId
        ? doc(db, "stores", STORE, "guests", "reservations", "records", reservationId)
        : null;
      const reservationTableRef = reservationTableId
        ? doc(db, "stores", STORE, "guests", "tables", "records", reservationTableId)
        : null;

      await runTransaction(db, async transaction => {
        const reads = await Promise.all([
          ...menuRefs.map(ref => transaction.get(ref)),
          ...(guestRef ? [transaction.get(guestRef)] : []),
          ...promotionRefs.map(ref => transaction.get(ref)),
          ...(voucherRef ? [transaction.get(voucherRef)] : []),
          ...(reservationRef ? [transaction.get(reservationRef)] : []),
          ...(reservationTableRef ? [transaction.get(reservationTableRef)] : [])
        ]);

        const items = menuRefs.map((ref, index) => {
          const snap = reads[index];
          const [id, quantity] = entries[index];
          if (!snap.exists()) throw new Error(`Menu product no longer exists (${id}).`);
          const data = snap.data();
          const name = data.name || data.productName || data.title;
          const basePrice = Number(data.sellingPrice ?? data.price);
          const price = channelPrice(data, service);
          if (data.isMenuItem !== true || data.active === false || data.outOfStock === true)
            throw new Error(`${name || id} is not currently available in the menu.`);
          if (!name || !Number.isFinite(price) || price < 0 || !Number.isFinite(basePrice))
            throw new Error(`${name || id} has an invalid selling price.`);
          const stockMode = data.stockMode === "stocked" ? "stocked" : "made_to_order";
          const recipe = Array.isArray(data.recipe) ? data.recipe.map(line => ({
            ingredientId: line.ingredientId,
            ingredientName: line.ingredientName || "",
            quantity: Number(line.quantity),
            unit: line.unit || "",
            unitCost: line.unitCost ?? null
          })) : [];

          if (stockMode === "made_to_order" &&
              (!recipe.length || recipe.some(line =>
                !line.ingredientId || !Number.isFinite(line.quantity) || line.quantity <= 0
              )))
            throw new Error(`${name} needs a valid recipe before it can be ordered.`);

          return { id, name, price, quantity, stockMode, recipe };
        });

        let guest = null;
        if (guestRef) {
          const guestSnap = reads[menuRefs.length];
          if (!guestSnap.exists()) throw new Error("The selected guest profile no longer exists.");
          guest = { id: guestSnap.id, ...guestSnap.data() };
        }

        const orderNumber = "BL-" + salesRef.id.slice(-7).toUpperCase();
        const now = serverTimestamp();
        let reservationLink = null;
        if (reservationRef) {
          if (!reservationTableRef) throw new Error("The reservation has no assigned table.");
          const reservationIndex = menuRefs.length + (guestRef ? 1 : 0) +
            promotionRefs.length + (voucherRef ? 1 : 0);
          const reservationSnap = reads[reservationIndex];
          const reservationTableSnap = reads[reservationIndex + 1];
          if (!reservationSnap?.exists() || !reservationTableSnap?.exists()) {
            throw new Error("The linked reservation or assigned table no longer exists.");
          }
          reservationLink = buildReservationOrderLink({
            reservation: reservationSnap.data(),
            tableRecord: reservationTableSnap.data(),
            reservationId,
            tableId: reservationTableId,
            tableName: table.trim(),
            guestId: guest?.id || null,
          reservationId: reservationId || null,
            orderId: salesRef.id,
            orderNumber,
            actorUid: user.uid,
            now
          });
        }
        const verifiedTotal = items.reduce(
          (sum, item) => sum + item.price * item.quantity, 0
        );
        const promotionIndex = menuRefs.length + (guestRef ? 1 : 0);
        const verifiedPromotionDocs = reads.slice(promotionIndex, promotionIndex + promotionRefs.length);
        const verifiedPromotions = calculateOrderPromotions(
          verifiedTotal,
          verifiedPromotionDocs
            .filter(snap => snap.exists())
            .map(snap => ({ id: snap.id, ...snap.data() })),
          selectedPromotionIds,
          new Date(),
          { channel: service, orderType: service, items }
        );
        let voucher = null;
        let voucherDiscount = 0;
        if (voucherRef) {
          const voucherIndex = menuRefs.length + (guestRef ? 1 : 0) + promotionRefs.length;
          const voucherSnap = reads[voucherIndex];
          if (!voucherSnap.exists()) throw new Error("Promo code was not found.");
          voucher = { id: voucherSnap.id, ...voucherSnap.data() };
          const validation = validateVoucher(voucher, {
            subtotal: verifiedPromotions.total, guestId: guest?.id || null, now: new Date()
          });
          if (!validation.valid) throw new Error(validation.reason);
          if (verifiedPromotions.appliedPromotions.length &&
              (!voucher.stackable || verifiedPromotions.appliedPromotions.some(p => !p.stackable)))
            throw new Error("This promo code cannot be combined with the applied promotion. Remove the other promotion or use the better offer.");
          voucherDiscount = calculateVoucherDiscount(voucher, verifiedPromotions.total);
          if (voucherDiscount <= 0) throw new Error("Promo code does not provide a valid discount.");
          transaction.update(voucherRef, {
            usedCount: Number(voucher.usedCount || 0) + 1,
            usedBy: [...(voucher.usedBy || []), ...(guest?.id ? [guest.id] : [])],
            lastRedeemedOrderId: salesRef.id,
            lastRedeemedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
        const grossAmount = verifiedTotal;
        const discountAmount = Number((verifiedPromotions.discountAmount + voucherDiscount).toFixed(2));
        const netAmount = Math.max(0, Number((grossAmount - discountAmount).toFixed(2)));
        const payload = {
          transactionId: salesRef.id,
          storeId: STORE,
          orderNumber,
          items: items.map((item, index) => ({
            ...item,
            lineId: `line_${index + 1}`,
            productId: item.id,
            basePrice: item.price,
            lineTotal: Number((item.price * item.quantity).toFixed(2)),
            gross_amount: Number((item.price * item.quantity).toFixed(2)),
            discount_amount: Number((discountAmount * (item.price * item.quantity / (grossAmount || 1))).toFixed(2)),
            discount_type_id: voucher ? "promo_code" : verifiedPromotions.appliedPromotions[0]?.id || null,
            net_amount: Number((item.price * item.quantity - discountAmount * (item.price * item.quantity / (grossAmount || 1))).toFixed(2))
          })),
          serviceType: service,
          channel: service,
          queueReference: orderNumber,
          customerName: guest?.name || customer.trim(),
          guestId: guest?.id || null,
          guestPhone: guest?.phone || "",
          tableNumber: table.trim(),
          notes: notes.trim(),
          subtotal: verifiedPromotions.subtotal,
          gross_amount: grossAmount,
          discountAmount,
          discount_type_id: voucher ? "promo_code" : verifiedPromotions.appliedPromotions.map(p => p.id),
          voucherCode: voucher?.id || null,
          voucherDiscount,
          appliedPromotions: verifiedPromotions.appliedPromotions,
          total: netAmount,
          net_amount: netAmount,
          paymentStatus: "unpaid",
          paidAmount: 0,
          balanceDue: netAmount,
          lastPaymentId: null,
          paymentMethod: null,
          paidAt: null,
          promotionTimeBasis: "opened", promotionEvaluatedAt: new Date(),
          status: "new",
          createdAt: now,
          updatedAt: now,
          createdBy: user.uid,
          updatedBy: user.uid,
          actorUid: user.uid,
          sourceModule: "pos",
          schemaVersion: 1
        };

        transaction.set(salesRef, payload);
        transaction.set(kitchenRef, { ...payload, salesOrderId: salesRef.id });
        if (reservationRef && reservationLink) transaction.update(reservationRef, reservationLink);
      });

      setCart([]);
      setCustomer("");
      setSelectedGuestId("");
      setReservationId("");
      setReservationTableId("");
      const params = new URLSearchParams(window.location.search);
      ["reservationId","guestId","customerName","table","tableId"].forEach(key => params.delete(key));
      window.history.replaceState({}, "", window.location.pathname + (params.toString() ? "?" + params.toString() : ""));
      setSelectedPromotionIds([]);
      setVoucherCode("");
      setTable("");
      setNotes("");
      setMessage("Order placed successfully. Prices verified against the current menu.");
    } catch (err) {
      setError("Could not place order: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  function openSplitChecks(order) {
    if (!order?.id || order.sourceModule !== "pos" || order.storeId !== STORE ||
        order.status === "cancelled" || order.paymentStatus === "paid") {
      setError("Split checks are available for unpaid orders created by the current POS.");
      return;
    }
    const lineAllocations = Object.fromEntries((order.items || []).map((item, index) => {
      const lineId = String(item.lineId || item.id || item.productId || `line_${index + 1}`);
      const quantity = Math.max(0, Math.floor(Number(item.quantity) || 0));
      const first = quantity >= 2 ? Math.floor(quantity / 2) : quantity;
      return [lineId, { A: first, B: quantity - first }];
    }));
    setSplitOrder(order);
    setSplitAllocations(lineAllocations);
    setSplitPaymentAmounts({});
    setSplitCashTendered("");
    setSplitReference("");
    setSplitCardLast4("");
    setSplitCardApproval("");
    setSplitPlatformOrderId("");
    setError("");
    setMessage("");
  }

  function closeSplitChecks() {
    if (busy) return;
    setSplitOrder(null);
    setSplitPlan(null);
    setSplitChecks([]);
    setSplitPayments([]);
    setSplitAllocations({});
    setSplitPaymentAmounts({});
  }

  async function saveSplitCheckPlan() {
    if (!splitOrder || splitPlan) return;
    const allocations = [];
    for (const item of splitOrder.items || []) {
      const lineId = String(item.lineId || item.id || item.productId || "");
      const assigned = splitAllocations[lineId] || { A: 0, B: 0 };
      for (const checkId of ["A", "B"]) {
        const quantity = Number(assigned[checkId] || 0);
        if (quantity > 0) allocations.push({ lineId, checkId, quantity });
      }
    }
    const counts = allocations.reduce((result, row) => {
      result[row.checkId] = (result[row.checkId] || 0) + row.quantity;
      return result;
    }, {});
    if (!counts.A || !counts.B) {
      setError("Both Check A and Check B must contain at least one item unit.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await createPosSplitCheckPlan({
        db, store: STORE, actorUid: auth.currentUser?.uid || "",
        orderId: splitOrder.id, allocations
      });
      setMessage(`Split-check plan created for ${splitOrder.orderNumber || splitOrder.id}. The original order total is preserved.`);
      setSplitPaymentAmounts(Object.fromEntries((result.checks || []).map(row => [row.checkId, row.total])));
    } catch (err) {
      setError("Could not create split checks: " + (err?.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function captureSplitCheckPayment() {
    if (!splitOrder || !splitPlan) return;
    const allocations = splitChecks.map(check => ({
      checkId: check.checkId,
      amountApplied: Number(splitPaymentAmounts[check.checkId] || 0)
    })).filter(row => row.amountApplied > 0);
    const amountApplied = Number(allocations.reduce((sum, row) => sum + row.amountApplied, 0).toFixed(2));
    if (!allocations.length || amountApplied <= 0) {
      setError("Enter a positive payment amount for at least one unpaid check.");
      return;
    }
    const payment = {
      type: splitPaymentType,
      amountTendered: splitPaymentType === "cash"
        ? Number(splitCashTendered || amountApplied)
        : amountApplied,
      referenceNumber: splitReference.trim(),
      network: splitCardNetwork,
      last4: splitCardLast4.trim(),
      approvalCode: splitCardApproval.trim(),
      platformOrderId: splitPlatformOrderId.trim()
    };
    const selectedShift = cashSessions.find(row => row.id === selectedCashShiftId);
    if (splitPaymentType === "cash" && !selectedShift) {
      setError("Select your open cashier shift before capturing a cash tender.");
      return;
    }
    const paymentRef = doc(collection(db, "stores", STORE, "sales", splitOrder.id, "payments"));
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await settlePosSplitCheckPayment({
        db, store: STORE, actorUid: auth.currentUser?.uid || "",
        orderId: splitOrder.id, paymentId: paymentRef.id,
        allocations, payment,
        ...(splitPaymentType === "cash"
          ? { shiftId: selectedShift.id, terminalId: selectedShift.terminalId }
          : {})
      });
      setMessage(`Payment captured: ${money(result.amountApplied)} applied to ${result.checks.length} check(s).${result.ledgerPosted ? " Sales Ledger reconciled." : ""}`);
      setSplitCashTendered("");
      setSplitReference("");
      setSplitCardLast4("");
      setSplitCardApproval("");
      setSplitPlatformOrderId("");
      setSplitPaymentAmounts(Object.fromEntries(result.checks.map(row => [row.checkId, row.balanceDue])));
    } catch (err) {
      setError("Could not capture split-check payment: " + (err?.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function retryCustomerOrderNotification(order) {
    if (!order?.id || order.status !== "completed" || !order.guestId) {
      setError("Only completed orders linked to a customer profile can be retried.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await notifyCompletedOrder(order.id);
      if (result?.accepted && !result?.skipped) {
        setMessage(`Customer notification event submitted for ${order.orderNumber || order.id}. Existing event IDs are idempotent; this does not create or change an order.`);
      } else if (result?.skipped) {
        setMessage(`Customer notification was skipped: ${result.skipped}`);
      } else {
        setError(result?.error || "Customer notification request was not accepted.");
      }
    } catch (err) {
      setError("Could not retry customer notification: " + (err?.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(order, status) {
    setError("");
    setMessage("");
    setBusy(true);

    try {
      const salesRef = doc(db, "stores", STORE, "sales", order.id);
      const kitchenRef = doc(db, "stores", STORE, "kitchen", order.id);

      await runTransaction(db, async transaction => {
        const [salesSnap, kitchenSnap] = await Promise.all([
          transaction.get(salesRef),
          transaction.get(kitchenRef)
        ]);

        if (!salesSnap.exists()) throw new Error("Sales order no longer exists.");
        if (!kitchenSnap.exists()) throw new Error("Kitchen ticket is missing.");

        const current = salesSnap.data();
        const currentStatus = current.status || "new";
        const kitchenStatus = kitchenSnap.data().status || "new";
        const reservationRef = current.reservationId
          ? doc(db, "stores", STORE, "guests", "reservations", "records", current.reservationId)
          : null;
        const reservationSnap = reservationRef ? await transaction.get(reservationRef) : null;
        if (reservationRef && (!reservationSnap?.exists() || reservationSnap.data().salesOrderId !== order.id)) {
          throw new Error("The linked reservation no longer references this POS order.");
        }

        if (!["new", "preparing", "ready", "completed", "cancelled"].includes(status))
          throw new Error("Invalid order status.");

        if (currentStatus === "completed") {
          if (kitchenStatus !== "completed") {
            throw new Error("This completed order has an out-of-sync kitchen ticket. Ask a manager to review it.");
          }
          return "already-completed";
        }

        if (currentStatus === "cancelled") {
          throw new Error("Cancelled orders cannot be changed.");
        }

        if (currentStatus !== kitchenStatus)
          throw new Error("Sales and kitchen statuses are out of sync. Refresh before retrying.");

        const allowedNext = {
          new: ["preparing", "cancelled"],
          preparing: ["ready", "cancelled"],
          ready: ["completed", "cancelled"]
        };
        if (!allowedNext[currentStatus]?.includes(status))
          throw new Error(`Cannot change an order from ${currentStatus} to ${status}.`);

        // Read reward documents before any transaction writes.
        const loyaltyReward = status === "completed"
          ? await prepareLoyaltyReward(transaction, {
              db, store: STORE, orderId: order.id,
              guestId: current.guestId,
              total: Math.max(0, Number(current.subtotal || current.total || 0) - Number(current.discountAmount || 0)),
              config: loyaltyConfig,
              context: {
                channel: String(current.serviceType || "dine-in").toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, ""),
                items: (current.items || []).map(item => ({
                  id: item.id, category: item.category, quantity: item.quantity,
                  price: Number(item.price || 0),
                  netLineTotal: Number(item.price || 0) * Number(item.quantity || 0) * (
                    Number(current.subtotal || 0) > 0
                      ? Math.max(0, Number(current.subtotal || 0) - Number(current.discountAmount || 0)) / Number(current.subtotal || 0)
                      : 1
                  )
                }))
              }
            })
          : null;

        const actorUid = auth.currentUser?.uid || "";
        const now = serverTimestamp();
        const updates = { status, updatedAt: now, updatedBy: actorUid, actorUid };
        if (status === "completed") {
          updates.completedBy = actorUid;
        }

        if (status === "completed") {
          const menuQuantities = new Map();
          for (const item of current.items || []) {
            const productId = item.id;
            const quantity = Number(item.quantity);
            if (!productId || !Number.isInteger(quantity) || quantity <= 0)
              throw new Error("Order contains an invalid product or quantity.");

            const savedMode = item.stockMode === "stocked" ? "stocked" :
              item.stockMode === "made_to_order" ? "made_to_order" : null;
            const savedRecipe = Array.isArray(item.recipe) ? item.recipe : null;
            const existing = menuQuantities.get(productId);

            if (existing) {
              if (existing.stockMode !== savedMode ||
                  JSON.stringify(existing.recipe) !== JSON.stringify(savedRecipe))
                throw new Error("Order contains inconsistent product snapshots.");
              existing.quantity += quantity;
            } else {
              menuQuantities.set(productId, {
                quantity,
                stockMode: savedMode,
                recipe: savedRecipe,
                name: item.name || productId
              });
            }
          }
          if (!menuQuantities.size) throw new Error("This order has no valid items.");

          const menuEntries = [...menuQuantities.entries()];
          const menuRefs = menuEntries.map(([id]) => doc(db, "stores", STORE, "inventory", id));
          const menuSnaps = await Promise.all(menuRefs.map(ref => transaction.get(ref)));
          const ingredientRequirements = new Map();
          const legacyDeductions = [];

          for (let index = 0; index < menuSnaps.length; index += 1) {
            const snap = menuSnaps[index];
            const [menuId, snapshot] = menuEntries[index];
            if (!snap.exists()) throw new Error(`Menu product no longer exists (${menuId}).`);

            // New orders use their saved snapshot. Older orders fall back to current menu data.
            const menu = snap.data();
            const stockMode = snapshot.stockMode || (
              menu.stockMode === "stocked" ? "stocked" : "made_to_order"
            );
            const recipe = snapshot.recipe || menu.recipe || [];
            const soldQty = snapshot.quantity;

            if (stockMode === "stocked") {
              legacyDeductions.push({
                id: menuId, quantity: soldQty, name: snapshot.name || menu.name || menuId
              });
            } else if (Array.isArray(recipe) && recipe.length) {
              const expandBOM = async (lines, multiplier, stack = []) => {
                for (const line of lines) {
                  const componentId = line.ingredientId;
                  const perItem = Number(line.quantity);
                  if (!componentId || !Number.isFinite(perItem) || perItem <= 0)
                    throw new Error(`The recipe for ${menu.name || menuId} contains an invalid component quantity.`);
                  if (stack.includes(componentId))
                    throw new Error(`Circular sub-recipe detected in ${menu.name || menuId}.`);
                  const componentRef = doc(db, "stores", STORE, "inventory", componentId);
                  const componentSnap = await transaction.get(componentRef);
                  if (!componentSnap.exists())
                    throw new Error(`Recipe component no longer exists (${componentId}).`);
                  const component = componentSnap.data();
                  const required = perItem * multiplier;
                  if (component.recordType === "sub_recipe") {
                    if (!Array.isArray(component.recipe) || !component.recipe.length ||
                        !(Number(component.batchYield) > 0))
                      throw new Error(`${component.name || componentId} has an incomplete prep-batch BOM or yield.`);
                    // A sub-recipe is consumed from its own prepared stock; its raw inputs
                    // were deducted when that batch was produced. Do not double-deduct them.
                    const before = Number(component.stockOnHand);
                    if (!Number.isFinite(before) || before < required)
                      throw new Error(`Insufficient prep-batch stock for ${component.name || componentId}.`);
                    ingredientRequirements.set(componentId,
                      (ingredientRequirements.get(componentId) || 0) + required);
                  } else if (component.recordType === "raw_material") {
                    ingredientRequirements.set(componentId,
                      (ingredientRequirements.get(componentId) || 0) + required);
                  } else {
                    throw new Error(`${component.name || componentId} is not a valid raw ingredient or prep batch.`);
                  }
                }
              };
              await expandBOM(recipe, soldQty);
            } else {
              throw new Error(
                `${menu.name || menuId} has no recipe. Add a valid recipe before completing this order.`
              );
            }
          }

          const ingredientEntries = [...ingredientRequirements.entries()];
          const ingredientRefs = ingredientEntries.map(([id]) => doc(db, "stores", STORE, "inventory", id));
          const ingredientSnaps = ingredientRefs.length
            ? await Promise.all(ingredientRefs.map(ref => transaction.get(ref)))
            : [];

          const deductions = [];
          ingredientSnaps.forEach((snap, index) => {
            const [ingredientId, quantity] = ingredientEntries[index];
            if (!snap.exists()) throw new Error(`Recipe ingredient no longer exists (${ingredientId}).`);
            const material = snap.data();
            if (!["raw_material", "sub_recipe"].includes(material.recordType))
              throw new Error(`${material.name || ingredientId} is not a valid inventory BOM component.`);
            const stock = material.stockOnHand;
            if (typeof stock !== "number" || !Number.isFinite(stock))
              throw new Error(`Stock has not been counted for ${material.name || ingredientId}.`);
            if (stock < quantity)
              throw new Error(`Insufficient ${material.name || ingredientId}. Available: ${stock} ${material.unit || ""}; required: ${quantity} ${material.unit || ""}.`);
            deductions.push({
              ref: ingredientRefs[index], productId: ingredientId,
              name: material.name || ingredientId, before: stock, quantity,
              after: stock - quantity, unit: material.unit || ""
            });
          });

          for (const legacy of legacyDeductions) {
            const ref = doc(db, "stores", STORE, "inventory", legacy.id);
            const snap = menuSnaps[menuEntries.findIndex(([id]) => id === legacy.id)];
            const stock = snap.data().stockOnHand;
            if (typeof stock !== "number" || !Number.isFinite(stock))
              throw new Error(`Stock has not been counted for ${legacy.name}. Add a recipe or complete its stocktake.`);
            if (stock < legacy.quantity)
              throw new Error(`Insufficient stock for ${legacy.name}. Available: ${stock}; required: ${legacy.quantity}.`);
            deductions.push({
              ref, productId: legacy.id, name: legacy.name,
              before: stock, quantity: legacy.quantity, after: stock - legacy.quantity, unit: ""
            });
          }

          for (const item of deductions) {
            const movementId = `sale_${order.id}`;
            const movementRef = doc(
              db, "stores", STORE, "inventory", item.productId, "movements", movementId
            );
            transaction.update(item.ref, {
              stockOnHand: item.after,
              updatedAt: now,
              updatedBy: auth.currentUser?.uid || null,
              lastSaleOrderId: order.id,
              lastSaleMovementId: movementId
            });
            transaction.set(movementRef, {
              type: ingredientRequirements.has(item.productId) ? "recipe_sale" : "sale",
              quantityBefore: item.before,
              quantityChange: -item.quantity,
              quantityAfter: item.after,
              unit: item.unit,
              reason: `Completed order ${current.orderNumber || order.id}`,
              salesOrderId: order.id,
              productId: item.productId,
              actorUid: auth.currentUser?.uid || null,
              createdAt: now
            });
          }
          updates.completedAt = now;

          applyLoyaltyReward(transaction, loyaltyReward, {
            orderNumber: current.orderNumber || order.id,
            actorUid: auth.currentUser?.uid || "",
            now
          });
        }
        transaction.update(salesRef, updates);
        transaction.update(kitchenRef, updates);
        if (reservationRef) transaction.update(reservationRef, {
          orderStatus: status,
          orderUpdatedAt: now,
          updatedAt: now,
          updatedBy: actorUid,
          ...(status === "completed" ? { orderCompletedAt: now } : {}),
          ...(status === "cancelled" ? { orderCancelledAt: now } : {})
        });
      });
      if (status === "completed" && order.guestId) {
        void notifyCompletedOrder(order.id);
      }

      setMessage(
        status === "completed"
          ? `${order.orderNumber} completed. Stock deductions recorded.`
          : `${order.orderNumber} updated to ${status}.`
      );
    } catch (err) {
      setError("Could not update order: " + err.message);
    } finally {
      setBusy(false);
    }
  }


  async function createPrepTask() {
    const name = prepTaskName.trim();
    const quantity = Number(prepTaskQty);
    if (!name || !Number.isFinite(quantity) || quantity <= 0) {
      setError("Enter a prep task and a valid quantity.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const ref = doc(collection(db, "stores", STORE, "prepTasks"));
      await writeBatch(db).set(ref, {
        name, plannedQuantity: quantity, completedQuantity: 0,
        status: "pending", createdAt: serverTimestamp(),
        createdBy: auth.currentUser?.uid || null
      }).commit();
      setPrepTaskName("");
      setPrepTaskQty("1");
      setMessage("Prep task saved.");
    } catch (err) {
      setError("Could not save prep task: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  async function togglePrepTask(task) {
    try {
      const done = task.status !== "completed";
      await updateDoc(doc(db, "stores", STORE, "prepTasks", task.id), {
        status: done ? "completed" : "pending",
        completedQuantity: done ? Number(task.plannedQuantity || 0) : 0,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      setError("Could not update prep task: " + err.message);
    }
  }

  async function savePrepBatch() {
    if (batchProcessingRef.current) return;
    const name = batchName.trim();
    const planned = Number(batchPlanned);
    const actual = Number(batchActual);
    const output = inventoryItems.find(x => x.id === batchOutputId);

    if (!name || !output || !Number.isFinite(planned) || planned <= 0 ||
        !Number.isFinite(actual) || actual <= 0) {
      setError("Select an output and enter a batch name, planned yield and actual yield greater than zero.");
      return;
    }

    if (batchType === "sub_recipe" && output.recordType !== "sub_recipe") {
      setError("Select a sub-recipe as the production output."); return;
    }
    if (batchType === "raw_material" && output.recordType !== "raw_material") {
      setError("Select a raw material as the production output.");
      return;
    }
    if (batchType === "finished_product" &&
        (output.isMenuItem !== true || output.stockMode !== "stocked")) {
      setError("Select a menu product configured as Produced / stocked in Menu recipes.");
      return;
    }

    batchProcessingRef.current = true;
    setBusy(true);
    setError("");
    setMessage("");

    try {
      const batchRef = doc(collection(db, "stores", STORE, "prepBatches"));
      const outputRef = doc(db, "stores", STORE, "inventory", output.id);
      const actorUid = auth.currentUser?.uid || null;

      await runTransaction(db, async transaction => {
        const existingBatch = await transaction.get(batchRef);
        if (existingBatch.exists()) throw new Error("This batch has already been processed.");

        const outputSnap = await transaction.get(outputRef);
        if (!outputSnap.exists()) throw new Error("The production output no longer exists.");

        const outputData = outputSnap.data();
        if (batchType === "sub_recipe" && outputData.recordType !== "sub_recipe") throw new Error("The selected output is no longer a sub-recipe.");
        if (batchType === "raw_material" && outputData.recordType !== "raw_material")
          throw new Error("The selected output is no longer a raw material.");
        if (batchType === "finished_product" &&
            (outputData.isMenuItem !== true || outputData.stockMode !== "stocked" || outputData.active === false))
          throw new Error("The selected product must be active and configured as Produced / stocked.");
        const outputBefore = outputData.stockOnHand;
        if (typeof outputBefore !== "number" || !Number.isFinite(outputBefore) || outputBefore < 0)
          throw new Error("Output stock must have a valid counted quantity before production.");

        const deductions = new Map();

        if (batchType === "finished_product" || batchType === "sub_recipe") {
          if (!Array.isArray(outputData.recipe) || !outputData.recipe.length)
            throw new Error("This BOM has no saved recipe.");
          for (const line of outputData.recipe) {
            const id = line.ingredientId;
            const quantity = Number(line.quantity) * actual;
            if (!id || !Number.isFinite(quantity) || quantity <= 0)
              throw new Error("The BOM contains an invalid component quantity.");
            deductions.set(id, (deductions.get(id) || 0) + quantity);
          }
        }

        const inputRecords = [];
        for (const [id, quantity] of deductions) {
          const ref = doc(db, "stores", STORE, "inventory", id);
          const snap = await transaction.get(ref);
          if (!snap.exists()) throw new Error("A recipe ingredient no longer exists.");
          const data = snap.data();
          if (!["raw_material", "sub_recipe"].includes(data.recordType))
            throw new Error("A production BOM input is not valid inventory.");
          const before = data.stockOnHand;
          if (typeof before !== "number" || !Number.isFinite(before) || before < quantity)
            throw new Error(`Insufficient stock for ${data.name || id}.`);
          inputRecords.push({ id, ref, name: data.name || id, unit: data.unit || "", before, quantity });
        }

        const now = serverTimestamp();
        const reason = `Production batch: ${name}`;

        for (const item of inputRecords) {
          const movementRef = doc(collection(db, "stores", STORE, "inventory", item.id, "movements"));
          transaction.update(item.ref, {
            stockOnHand: item.before - item.quantity,
            updatedAt: now,
            updatedBy: actorUid
          });
          transaction.set(movementRef, {
            type: "production_consumption",
            quantityBefore: item.before,
            quantityChange: -item.quantity,
            quantityAfter: item.before - item.quantity,
            unit: item.unit,
            reason,
            productionBatchId: batchRef.id,
            actorUid,
            createdAt: now
          });
        }

        const outputMovementRef = doc(collection(
          db, "stores", STORE, "inventory", output.id, "movements"
        ));
        transaction.update(outputRef, {
          stockOnHand: outputBefore + actual,
          updatedAt: now,
          updatedBy: actorUid
        });
        transaction.set(outputMovementRef, {
          type: "production_output",
          quantityBefore: outputBefore,
          quantityChange: actual,
          quantityAfter: outputBefore + actual,
          unit: outputData.unit || "",
          reason,
          productionBatchId: batchRef.id,
          actorUid,
          createdAt: now
        });

        transaction.set(batchRef, {
          name,
          batchType,
          outputProductId: output.id,
          outputProductName: outputData.name || outputData.productName || name,
          outputUnit: outputData.unit || "",
          plannedYield: planned,
          actualYield: actual,
          variance: actual - planned,
          inputDeductions: inputRecords.map(x => ({
            ingredientId: x.id,
            ingredientName: x.name,
            quantity: x.quantity,
            unit: x.unit
          })),
          status: "completed",
          createdAt: now,
          createdBy: actorUid
        });
      });

      setBatchName("");
      setBatchPlanned("");
      setBatchActual("");
      setBatchOutputId("");
      setMessage("Production batch completed. Inventory and movements were updated.");
    } catch (err) {
      setError("Could not process production batch: " + err.message);
    } finally {
      batchProcessingRef.current = false;
      setBusy(false);
    }
  }

  const guestById = useMemo(
    () => new Map(guests.map(guest => [guest.id, guest])),
    [guests]
  );

  const historyOrders = orders.filter(order => {
    const linkedGuest = order.guestId ? guestById.get(order.guestId) : null;
    const q = historySearch.trim().toLowerCase();
    const matchesText = !q || [
      order.orderNumber, order.customerName, order.guestPhone,
      linkedGuest?.name, linkedGuest?.phone,
      order.serviceType, order.status, order.tableNumber
    ].some(value => String(value || "").toLowerCase().includes(q));
    return matchesText && (historyStatus === "all" || order.status === historyStatus);
  });

  const activeOrders = orders.filter(o => !["completed", "cancelled"].includes(o.status));
  const kitchenActive = tickets.filter(o => !["completed", "cancelled"].includes(o.status));
  const categories = ["All", "Burgers", "Combos", "Sides", "Drinks/Shakes", "Add-Ons", ...new Set(products.map(p => p.category || "Other"))].filter((v,i,a) => a.indexOf(v) === i);
  const visibleProducts = products.filter(p =>
    (activeCategory === "All" || p.category === activeCategory || (activeCategory === "Drinks/Shakes" && /drink|shake/i.test(p.category))) &&
    p.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <section className={`sk-workspace ${view === "pos" ? "sk-view-pos" : ""}`}>

      {error && <div className="sk-alert error">{error}</div>}
      {message && <div className="sk-alert success">{message}</div>}

      {view === "pos" && (
        <div className="sk-pos-v2">
          <header className="sk-pos-command">
            <div className="sk-pos-channels" aria-label="Order channel">
              {["Dine-in","Takeaway","Pickup","In-house Delivery","GrabFood","Foodpanda"].map(channel => (
                <button key={channel} className={service === channel ? "active" : ""} onClick={() => { setService(channel); setCart(items => items.map(item => ({...item, price: channelPrice(item, channel)}))); }}>{channel}</button>
              ))}
            </div>
            <div className="sk-pos-context">
              {service === "Dine-in" ? <span>TABLE <b>{table || "Not assigned"}</b></span> : service === "Takeaway" || service === "Pickup" ? <span>QUEUE <b>Assigned on order save</b></span> : <span>DELIVERY <b>Reference not assigned</b></span>}
            </div>
            <div className="sk-pos-tools">
              <button onClick={() => setShow86(v => !v)} className={show86 ? "active" : ""}>86'd ({products.filter(p => p.outOfStock || p.available === 0).length})</button>
              <button onClick={parkCurrentOrder} disabled={!cart.length}>Park</button>
              <button onClick={() => setView("history")}>Recent orders</button>
            </div>
          </header>

          <div className="sk-pos-columns">
            <main className="sk-pos-catalog">
              <div className="sk-pos-search"><Search size={18}/><input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder="Search products, SKU or barcode..."/></div>
              <div className="sk-pos-category-rail">
                {categories.filter(category => category !== "All").map(category => (
                  <button key={category} className={activeCategory === category ? "active" : ""} onClick={() => setActiveCategory(category)}>{category}</button>
                ))}
                <button className={activeCategory === "All" ? "active" : ""} onClick={() => setActiveCategory("All")}>All items</button>
              </div>
              {parkedOrders.length > 0 && <div className="sk-pos-parked"><b>Parked orders</b>{parkedOrders.map(order => <button key={order.id} onClick={() => resumeParkedOrder(order.id)}>Resume · {order.customer || order.table || new Date(order.parkedAt).toLocaleTimeString()} · {order.cart.reduce((n,x)=>n+x.quantity,0)} items</button>)}</div>}
              <div className="sk-pos-catalog-heading"><div><h2>Menu catalog</h2><p>Live products and active channel prices</p></div><span>{visibleProducts.filter(p => show86 ? (p.outOfStock || p.available === 0) : !(p.outOfStock || p.available === 0)).length} products</span></div>
              <div className="sk-pos-product-grid">
                {productsLoading && <p className="sk-empty">Loading live menu...</p>}
                {!productsLoading && !visibleProducts.filter(p => show86 ? (p.outOfStock || p.available === 0) : !(p.outOfStock || p.available === 0)).length && <p className="sk-empty">{show86 ? "No products are currently marked 86." : "No matching active products. Configure products in Products & Menu Catalog."}</p>}
                {visibleProducts.filter(p => show86 ? (p.outOfStock || p.available === 0) : !(p.outOfStock || p.available === 0)).map(product => (
                  <button key={product.id} type="button" className={"sk-pos-product" + (selectedProduct?.id === product.id ? " selected" : "") + (product.outOfStock || product.available === 0 ? " unavailable" : "")} aria-disabled={product.outOfStock || product.available === 0} onClick={() => setSelectedProduct(product)}>
                    <small>{product.category || "Other"}</small><strong>{product.name}</strong><b>{money(channelPrice(product, service))}</b>
                    <span>{product.available === 0 || product.outOfStock ? "86 · Unavailable" : product.available !== null ? product.available + " available" : "Available"}</span>
                    {(product.modifierGroups?.length || product.modifiers?.length) ? <i>Modifiers configured</i> : null}
                  </button>
                ))}
              </div>
              <section className="sk-pos-ongoing">
                <div><h3>Ongoing orders</h3><button onClick={() => setView("queue")}>Open queue →</button></div>
                <div className="sk-pos-ongoing-list">
                  {!activeOrders.length && <p>No active orders.</p>}
                  {activeOrders.slice(0,3).map(order => <article key={order.id}><b>{order.orderNumber || order.id}</b><span className={"sk-status " + (order.status || "new")}>{order.status || "new"}</span><small>{(order.items || []).map(i => i.quantity + "× " + i.name).join(", ")}</small></article>)}
                </div>
              </section>
            </main>

            <aside className="sk-pos-modifier">
              <div className="sk-pos-column-title"><div><small>ITEM BUILDER</small><h2>{selectedProduct ? selectedProduct.name : "Select a product"}</h2></div><button onClick={() => setSelectedProduct(null)} disabled={!selectedProduct}>×</button></div>
              {selectedProduct ? <>
                <div className="sk-pos-selected-price"><span>Active channel price</span><b>{money(channelPrice(selectedProduct, service))}</b></div>
                {(selectedProduct.outOfStock || selectedProduct.available === 0) && (
                  <div className="sk-pos-availability-warning" role="status">
                    <strong>Currently unavailable</strong>
                    <span>{selectedProduct.availabilityReason || "This item is marked 86 or its required stock is not available."} It can be inspected, but cannot be added to the ticket until stock is available.
                    </span>
                  </div>
                )}
                {selectedProduct.comboUpgradeProductId && cart.some(line => line.id === selectedProduct.id) && <button className="sk-pos-meal" onClick={() => { upgradeToCombo(selectedProduct); setSelectedProduct(null); }}>Make it a meal</button>}
                <div className="sk-pos-modifier-content">
                  <h3>Product details</h3>
                  <p>{selectedProduct.category || "Menu item"} · {selectedProduct.stockMode === "stocked" ? "Stock-controlled" : "Recipe-based"}</p>
                  <div className="sk-pos-config-note">
                    {(selectedProduct.modifierGroups?.length || selectedProduct.modifiers?.length)
                      ? "Modifier data is present on this product. Full priced modifier/BOM application is not yet enabled for POS checkout; the item is added without altering its recipe."
                      : "No modifier groups are configured for this product yet. Add real modifier groups in the menu catalog before using required choices or paid add-ons."}
                  </div>
                  <h3>Kitchen notes</h3>
                  <p>Use the ticket note field for instructions. Standardized allergy flags and ingredient swaps require configured modifier-to-BOM rules.</p>
                </div>
                <div className="sk-pos-modifier-footer"><button onClick={() => setSelectedProduct(null)}>Cancel</button><button className="primary" disabled={selectedProduct.outOfStock || selectedProduct.available === 0} onClick={() => { changeItem(selectedProduct, 1); setSelectedProduct(null); }}>Add to ticket</button></div>
              </> : <div className="sk-pos-builder-empty"><ShoppingBag size={28}/><p>Choose a menu tile to inspect it and add it to the live ticket.</p></div>}
            </aside>

            <aside className="sk-pos-ticket">
              <div className="sk-pos-column-title"><div><small>ACTIVE CHECK</small><h2>Current ticket</h2><p>{cart.reduce((n,i) => n + i.quantity, 0)} items · {service}</p></div><ShoppingBag size={20}/></div>
              <label>Guest / house account lookup</label>
              <select value={selectedGuestId} disabled={!guests.length} onChange={e => { const id=e.target.value; const guest=guests.find(g=>g.id===id); setSelectedGuestId(id); if(guest) setCustomer(guest.name || ""); }}>
                <option value="">{guests.length ? "Walk-in customer" : "No guest profiles available"}</option>
                {guests.slice().sort((a,b)=>String(a.name || "").localeCompare(String(b.name || ""))).map(g=><option key={g.id} value={g.id}>{g.name || "Unnamed guest"}{g.phone ? " · " + g.phone : ""}</option>)}
              </select>
              <input value={customer} onChange={e=>{setCustomer(e.target.value);const linked=guests.find(g=>g.id===selectedGuestId);if(linked && linked.name!==e.target.value)setSelectedGuestId("");}} placeholder="Customer name / phone"/>
              {service === "Dine-in" && <label>Table number</label>}
              {service === "Dine-in" && <input value={table} onChange={e=>setTable(e.target.value)} placeholder="Assign table"/>}
              <div className="sk-pos-ticket-lines">
                {!cart.length && <div className="sk-builder-empty"><ShoppingBag size={26}/><p>Ticket is empty</p><small>Select products from the catalog.</small></div>}
                {cart.map(item => <article className="sk-pos-ticket-line" key={item.id}>
                  <div className="sk-pos-ticket-line-head"><button onClick={()=>setSelectedProduct(products.find(p=>p.id===item.id) || item)}>{item.name}</button><b>{money(item.price * item.quantity)}</b></div>
                  <small>{money(item.price)} each · Draft</small>
                  {item.comboUpgradeProductId && <button className="sk-inline-upgrade" onClick={()=>upgradeToCombo(item)}>Make it a meal</button>}
                  <div className="sk-quantity"><button onClick={()=>changeItem(item,-1)} aria-label="Decrease"><Minus size={13}/></button><b>{item.quantity}</b><button onClick={()=>changeItem(item,1)} aria-label="Increase"><Plus size={13}/></button></div>
                </article>)}
              </div>
              <label>Voucher / promo code</label><input value={voucherCode} onChange={e=>setVoucherCode(e.target.value.toUpperCase())} placeholder="Enter code"/>
              {eligibleManualPromotions.map(p=><label key={p.id} className="sk-promotion-option"><input type="checkbox" checked={selectedPromotionIds.includes(p.id)} onChange={e=>setSelectedPromotionIds(current=>e.target.checked?[...current,p.id]:current.filter(id=>id!==p.id))}/>{p.name} ({p.discountType === "percentage" ? p.discountValue + "%" : money(p.discountValue)})</label>)}
              <div className="sk-pos-ticket-totals"><div><span>Subtotal</span><b>{money(promotionPreview.subtotal)}</b></div><div><span>Discount</span><b>-{money(promotionPreview.discountAmount)}</b></div><div className="grand"><span>Net total</span><b>{money(promotionPreview.total)}</b></div></div>
              <label>Order / kitchen notes</label><textarea value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Allergy or preparation notes (manual note only)" rows="2"/>
              <button className="sk-place-order" disabled={busy || !cart.length} onClick={placeOrder}>{busy ? "Saving order..." : "Send / Save order"}</button>
              <p className="sk-checkout-foot">This saves a new order and kitchen ticket. It does not collect payment or claim a tender.</p>
            </aside>
          </div>
          <footer className="sk-pos-statusbar"><span>Cloud records · signed in as {auth.currentUser?.email || "staff account"}</span><span>{activeOrders.length} active orders · {kitchenActive.length} kitchen tickets</span><button onClick={() => setView("history")}>Recent Orders & Receipts</button></footer>
        </div>
      )}

      {view === "queue" && (
        <div className="sk-operations-panel">
          <div className="sk-section-heading"><div><h2>Order Queue</h2><p>Orders update automatically across connected screens.</p></div></div>
          <div className="sk-order-list">
            {!orders.length && <p className="sk-empty">No orders yet.</p>}
            {orders.map(order => (
              <div className="sk-order" key={order.id}>
                <div className="sk-order-main">
                  <strong>{order.orderNumber || order.id}</strong>
                  <span className={`sk-status ${order.status}`}>{order.status || "new"}</span>
                  <small>{order.serviceType} {order.tableNumber ? `· Table ${order.tableNumber}` : ""}{order.customerName ? `· ${order.customerName}` : ""} · {timeOf(order.createdAt)}</small>
                  <p>{(order.items || []).map(i => `${i.quantity}× ${i.name}`).join(", ")}</p>
                </div>
                <div className="sk-order-actions">
                  <strong>{money(order.total)}</strong>
                  {order.sourceModule === "pos" && order.paymentStatus !== "paid" && order.status !== "cancelled" &&
                    <button onClick={() => openSplitChecks(order)}>Split / pay</button>}
                  {order.status === "new" && <button onClick={() => updateStatus(order, "preparing")}>Start</button>}
                  {order.status === "preparing" && <button onClick={() => updateStatus(order, "ready")}>Mark ready</button>}
                  {order.status === "ready" && <button onClick={() => updateStatus(order, "completed")}>Complete</button>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {view === "kitchen" && (
        <div className="sk-operations-panel">
          <div className="sk-section-heading"><div><h2>Kitchen Display</h2><p>Live preparation tickets from the POS.</p></div></div>
          <div className="sk-kitchen-grid">
            {!kitchenActive.length && <p className="sk-empty">Kitchen is clear. New orders will appear here.</p>}
            {kitchenActive.map(ticket => (
              <article className="sk-ticket" key={ticket.id}>
                <div className="sk-ticket-top"><strong>{ticket.orderNumber}</strong><span className={`sk-status ${ticket.status}`}>{ticket.status}</span></div>
                <small><Clock3 size={13}/> {timeOf(ticket.createdAt)} · {ticket.serviceType} {ticket.tableNumber ? `· Table ${ticket.tableNumber}` : ""}</small>
                <ul>{(ticket.items || []).map((item, i) => <li key={i}><strong>{item.quantity}×</strong> {item.name}</li>)}</ul>
                {ticket.notes && <p className="sk-ticket-notes">{ticket.notes}</p>}
                {ticket.status === "new" && <button onClick={() => updateStatus(ticket, "preparing")}>Start preparation</button>}
                {ticket.status === "preparing" && <button onClick={() => updateStatus(ticket, "ready")}>Mark ready</button>}
                {ticket.status === "ready" && <button onClick={() => updateStatus(ticket, "completed")}>Complete order</button>}
              </article>
            ))}
          </div>
        </div>
      )}

      {view === "prep" && (
        <div className="sk-operations-panel">
          <div className="sk-section-heading">
            <div><h2>Prep & Batch Lists</h2><p>Assign preparation tasks and record batch production yields.</p></div>
          </div>

          <div className="sk-prep-form">
            <input value={prepTaskName} onChange={e => setPrepTaskName(e.target.value)} placeholder="Preparation task (e.g. Prepare burger patties)"/>
            <input type="number" min="0.01" step="0.01" value={prepTaskQty} onChange={e => setPrepTaskQty(e.target.value)} placeholder="Planned quantity"/>
            <button disabled={busy} onClick={createPrepTask}>Add prep task</button>
          </div>

          <h3 className="sk-subheading">Preparation tasks</h3>
          {!prepTasks.length && <p className="sk-empty">No preparation tasks yet.</p>}
          <div className="sk-prep-list">
            {prepTasks.map(task => (
              <article className="sk-prep-task" key={task.id}>
                <div>
                  <strong>{task.name}</strong>
                  <small>Planned: {task.plannedQuantity} · Completed: {task.completedQuantity || 0}</small>
                </div>
                <button className={task.status === "completed" ? "done" : ""} onClick={() => togglePrepTask(task)}>
                  {task.status === "completed" ? "Undo" : "Mark complete"}
                </button>
              </article>
            ))}
          </div>

          <div className="sk-prep-batch">
            <h3>Process production batch</h3>
            <p>Prepared raw materials add their actual quantity without ingredient deductions. Finished products consume their saved recipe.</p>
            <div className="sk-prep-form">
              <select value={batchType} onChange={e => { setBatchType(e.target.value); setBatchOutputId(""); }}>
                <option value="raw_material">Prepared raw material</option>
                <option value="sub_recipe">Sub-recipe / prep batch</option>
                <option value="finished_product">Finished menu product</option>
              </select>
              <select value={batchOutputId} onChange={e => setBatchOutputId(e.target.value)}>
                <option value="">Select production output</option>
                {inventoryItems.filter(x => batchType === "raw_material"
                  ? x.recordType === "raw_material"
                  : batchType === "sub_recipe" ? x.recordType === "sub_recipe"
                  : x.isMenuItem === true && x.active !== false && x.stockMode === "stocked"
                ).map(x => (
                  <option key={x.id} value={x.id}>
                    {x.name || x.productName || x.id}
                  </option>
                ))}
              </select>
              <input value={batchName} onChange={e => setBatchName(e.target.value)} placeholder="Batch name"/>
              <input type="number" min="0.01" step="0.01" value={batchPlanned} onChange={e => setBatchPlanned(e.target.value)} placeholder="Planned yield"/>
              <input type="number" min="0.01" step="0.01" value={batchActual} onChange={e => setBatchActual(e.target.value)} placeholder="Actual yield"/>
              <button disabled={busy} onClick={savePrepBatch}>Process batch & update stock</button>
            </div>
          </div>
        </div>
      )}

      {view === "history" && (
        <div className="sk-operations-panel">
          <div className="sk-section-heading">
            <div><h2>Recent Orders & Receipts</h2><p>Search sales records and review order details.</p></div>
            <span>{historyOrders.length} records</span>
          </div>
          <div className="sk-history-filters">
            <div className="sk-search">
              <Search size={18}/>
              <input value={historySearch} onChange={e => setHistorySearch(e.target.value)} placeholder="Search order, customer, phone, table or channel..."/>
            </div>
            <select value={historyStatus} onChange={e => setHistoryStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="new">New</option>
              <option value="preparing">Preparing</option>
              <option value="ready">Ready</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div className="sk-order-list">
            {!historyOrders.length && <p className="sk-empty">No matching orders found.</p>}
            {historyOrders.map(order => {
              const linkedGuest = order.guestId ? guestById.get(order.guestId) : null;
              const guestName = order.customerName || linkedGuest?.name ||
                (order.guestId ? "Linked customer profile" : "Walk-in");
              const guestPhone = order.guestPhone || linkedGuest?.phone || "";
              const isCompleted = String(order.status || "").toLowerCase() === "completed";
              return (
                <article className="sk-history-order" key={order.id}>
                  <div className="sk-history-order-top">
                    <strong>{order.orderNumber || order.id}</strong>
                    <span className={`sk-status ${order.status}`}>{order.status || "new"}</span>
                    <b>{money(order.total)}</b>
                  </div>
                  <p>{(order.items || []).map(item => `${item.quantity}× ${item.name}`).join(", ")}</p>
                  <small>
                    {guestName} · {order.serviceType || "Order"}
                    {order.tableNumber ? ` · Table ${order.tableNumber}` : ""}
                    {guestPhone ? ` · ${guestPhone}` : ""}
                    {" · "}{timeOf(order.createdAt)}
                  </small>
                  {order.sourceModule === "pos" && order.paymentStatus !== "paid" && order.status !== "cancelled" &&
                    <button className="sk-secondary-action" disabled={busy} onClick={() => openSplitChecks(order)}>Split checks / collect payment</button>}
                  {isCompleted && order.guestId && (
                    <button
                      type="button"
                      className="sk-secondary-action"
                      disabled={busy}
                      onClick={() => retryCustomerOrderNotification(order)}
                    >
                      Retry customer notification
                    </button>
                  )}
                </article>
              );
            })}
          </div>
          <p className="sk-history-note">Receipt printing, reprints, refunds and payment-provider reconciliation require their respective printer and payment integrations.</p>
        </div>
      )}
      {splitOrder && (
        <div className="sk-split-overlay" role="presentation">
          <section className="sk-split-modal" role="dialog" aria-modal="true" aria-labelledby="sk-split-title">
            <header className="sk-split-header">
              <div>
                <small>POS CHECKOUT</small>
                <h2 id="sk-split-title">Split checks · {splitOrder.orderNumber || splitOrder.id}</h2>
                <p>Original order total {money(splitOrder.total)} · {splitOrder.items?.length || 0} item lines</p>
              </div>
              <button type="button" onClick={closeSplitChecks} disabled={busy} aria-label="Close split checks">×</button>
            </header>

            {error && <div className="sk-split-error">{error}</div>}
            {message && <div className="sk-split-message">{message}</div>}

            {!splitPlan ? (
              <div className="sk-split-setup">
                <div className="sk-split-intro">
                  <strong>Assign each item quantity to a check.</strong>
                  <span>Every unit must be assigned exactly once. Both checks must contain at least one unit.</span>
                </div>
                <div className="sk-split-table">
                  <div className="sk-split-row sk-split-row-head">
                    <span>Order item</span><span>Qty</span><span>Check A</span><span>Check B</span>
                  </div>
                  {(splitOrder.items || []).map((item, index) => {
                    const lineId = String(item.lineId || item.id || item.productId || `line_${index + 1}`);
                    const quantity = Number(item.quantity || 0);
                    const assigned = splitAllocations[lineId] || { A: 0, B: 0 };
                    return (
                      <div className="sk-split-row" key={lineId}>
                        <div><strong>{item.name || item.productName || lineId}</strong><small>{money(item.price)} each</small></div>
                        <b>{quantity}</b>
                        <input aria-label={`${item.name} quantity for Check A`} type="number" min="0" max={quantity} step="1"
                          value={assigned.A ?? 0}
                          onChange={event => setSplitAllocations(current => ({
                            ...current, [lineId]: { ...(current[lineId] || {}), A: Math.max(0, Math.min(quantity, Math.floor(Number(event.target.value) || 0))) }
                          }))}/>
                        <input aria-label={`${item.name} quantity for Check B`} type="number" min="0" max={quantity} step="1"
                          value={assigned.B ?? 0}
                          onChange={event => setSplitAllocations(current => ({
                            ...current, [lineId]: { ...(current[lineId] || {}), B: Math.max(0, Math.min(quantity, Math.floor(Number(event.target.value) || 0))) }
                          }))}/>
                        <small className="sk-split-assigned">Assigned {Number(assigned.A || 0) + Number(assigned.B || 0)} / {quantity}</small>
                      </div>
                    );
                  })}
                </div>
                <div className="sk-split-footer">
                  <button type="button" onClick={closeSplitChecks} disabled={busy}>Cancel</button>
                  <button type="button" className="primary" onClick={saveSplitCheckPlan} disabled={busy}>
                    {busy ? "Creating checks..." : "Create Check A and B"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="sk-split-payment">
                <div className="sk-split-check-grid">
                  {splitChecks.map(check => (
                    <article className="sk-split-check-card" key={check.checkId}>
                      <div><small>CHECK {check.checkId}</small><span className={check.paymentStatus === "paid" ? "paid" : ""}>{check.paymentStatus || "unpaid"}</span></div>
                      <strong>{money(check.total)}</strong>
                      <p>Paid {money(check.paidAmount)} · Due {money(check.balanceDue)}</p>
                    </article>
                  ))}
                </div>

                <div className="sk-split-section-heading">
                  <div><h3>Capture payment</h3><p>Enter the amount applied to each check. Partial payments are supported.</p></div>
                </div>
                <div className="sk-split-amounts">
                  {splitChecks.map(check => (
                    <label key={check.checkId}>
                      <span>Check {check.checkId} · Due {money(check.balanceDue)}</span>
                      <input type="number" min="0" max={check.balanceDue} step="0.01"
                        disabled={Number(check.balanceDue || 0) <= 0}
                        value={splitPaymentAmounts[check.checkId] ?? Number(check.balanceDue || 0)}
                        onChange={event => setSplitPaymentAmounts(current => ({
                          ...current, [check.checkId]: Math.max(0, Math.min(Number(check.balanceDue || 0), Number(event.target.value) || 0))
                        }))}/>
                    </label>
                  ))}
                </div>

                <div className="sk-split-payment-fields">
                  <label>Payment method
                    <select value={splitPaymentType} onChange={event => setSplitPaymentType(event.target.value)}>
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="gcash">GCash</option>
                      <option value="maya">Maya</option>
                      <option value="qrph">QR Ph</option>
                      <option value="grabfood">GrabFood</option>
                      <option value="foodpanda">Foodpanda</option>
                    </select>
                  </label>
                  {splitPaymentType === "cash" && (
                    <>
                      <label>Cashier shift / terminal
                        <select value={selectedCashShiftId} onChange={event => setSelectedCashShiftId(event.target.value)}>
                          <option value="">Select open cashier shift</option>
                          {cashSessions.map(session => <option key={session.id} value={session.id}>{session.terminalId} · {session.id}</option>)}
                        </select>
                      </label>
                      <label>Cash received
                        <input type="number" min="0" step="0.01" value={splitCashTendered}
                          onChange={event => setSplitCashTendered(event.target.value)} placeholder="Defaults to applied amount"/>
                      </label>
                    </>
                  )}
                  {["gcash", "maya", "qrph"].includes(splitPaymentType) && (
                    <label>Reference number
                      <input value={splitReference} onChange={event => setSplitReference(event.target.value)} placeholder="Enter payment reference"/>
                    </label>
                  )}
                  {splitPaymentType === "card" && (
                    <>
                      <label>Card network
                        <select value={splitCardNetwork} onChange={event => setSplitCardNetwork(event.target.value)}>
                          <option value="visa">Visa</option><option value="mastercard">Mastercard</option>
                          <option value="amex">American Express</option><option value="jcb">JCB</option>
                        </select>
                      </label>
                      <label>Last 4 digits
                        <input value={splitCardLast4} maxLength="4" onChange={event => setSplitCardLast4(event.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="1234"/>
                      </label>
                      <label>Approval code
                        <input value={splitCardApproval} onChange={event => setSplitCardApproval(event.target.value)} placeholder="Bank approval code"/>
                      </label>
                    </>
                  )}
                  {["grabfood", "foodpanda"].includes(splitPaymentType) && (
                    <label>Platform order ID
                      <input value={splitPlatformOrderId} onChange={event => setSplitPlatformOrderId(event.target.value)} placeholder="Platform reference"/>
                    </label>
                  )}
                </div>

                <div className="sk-split-payment-summary">
                  <span>Applied now</span>
                  <strong>{money(splitChecks.reduce((sum, check) => sum + Number(splitPaymentAmounts[check.checkId] || 0), 0))}</strong>
                  {splitPaymentType === "cash" && <small>Estimated change {money(Math.max(0, Number(splitCashTendered || splitChecks.reduce((sum, check) => sum + Number(splitPaymentAmounts[check.checkId] || 0), 0)) - splitChecks.reduce((sum, check) => sum + Number(splitPaymentAmounts[check.checkId] || 0), 0)))}</small>}
                </div>

                <div className="sk-split-footer">
                  <button type="button" onClick={closeSplitChecks} disabled={busy}>Close</button>
                  <button type="button" className="primary" onClick={captureSplitCheckPayment} disabled={busy || !splitChecks.some(check => Number(check.balanceDue || 0) > 0)}>
                    {busy ? "Capturing..." : "Capture payment"}
                  </button>
                </div>

                <div className="sk-split-history">
                  <h3>Captured payment history</h3>
                  {!splitPayments.length && <p>No split-check payments captured yet.</p>}
                  {splitPayments.map(payment => (
                    <div key={payment.id}>
                      <span>{String(payment.type || "payment").toUpperCase()} · {payment.id}</span>
                      <strong>{money(payment.amountApplied)}</strong>
                      <small>{payment.createdAt?.toDate ? payment.createdAt.toDate().toLocaleString() : "Just now"}</small>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

    </section>
  );
}
