import React, { useEffect, useMemo, useState } from "react";
import { auth, db } from "../firebase";
import {
  addDoc, collection, doc, onSnapshot, serverTimestamp,
  updateDoc, runTransaction
} from "firebase/firestore";
import {
  Users, CalendarDays, Armchair, Award, Megaphone, Plus, Search, RefreshCw
} from "lucide-react";
import { buildGuestPurchaseHistory } from "../services/guestPurchaseHistory.js";
import CustomersHouseAccounts from "./CustomersHouseAccounts";
import LoyaltyRewards from "./LoyaltyRewards";

const STORE = "burgr-labb";
const base = ["stores", STORE, "guests"];
const path = (section) => collection(db, ...base, section, "records");
const profiles = () => collection(db, ...base);
const money = n => "₱" + Number(n || 0).toFixed(2);
const stamp = v => v?.toDate ? v.toDate().toLocaleString() : "Just now";

export default function GuestExperience({ initialTab = 'reservations' }) {
  const [tab, setTab] = useState(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const [guests, setGuests] = useState([]);
  const [sales, setSales] = useState([]);
  const [salesHistoryError, setSalesHistoryError] = useState("");
  const [salesHistoryLoading, setSalesHistoryLoading] = useState(true);
  const [reservations, setReservations] = useState([]);
  const [tables, setTables] = useState([]);
  const [loyalty, setLoyalty] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [guestForm, setGuestForm] = useState({ name: "", phone: "", email: "", notes: "" });
  const [booking, setBooking] = useState({ guestName: "", phone: "", email: "", date: "", time: "", duration: "75", partySize: "2", table: "", zone: "Main Dining", source: "walk-in", tags: "", notes: "" });
  const [reservationFilter, setReservationFilter] = useState("all");
  const [reservationView, setReservationView] = useState("agenda");
  const [timelineDate, setTimelineDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [tableForm, setTableForm] = useState({ name: "", seats: "2", shape: "round" });
  const floorZones = ["Main Dining", "Counter / Bar", "Al Fresco / Outdoor", "Takeout Waiting", "Delivery Staging"];
  const [floorZone, setFloorZone] = useState("Main Dining");
  const [floorDrag, setFloorDrag] = useState(null);
  const [pointsForm, setPointsForm] = useState({ guestId: "", points: "", reason: "" });
  const [campaign, setCampaign] = useState({ name: "", description: "", startDate: "", endDate: "", status: "draft" });
  const [discountPromotions, setDiscountPromotions] = useState([]);
  const [promotionForm, setPromotionForm] = useState({
    name: "", description: "", discountType: "fixed", discountValue: "",
    minimumSpend: "0", maximumDiscount: "", startDate: "", endDate: "",
    status: "draft", applicationMode: "manual", stackable: false, priority: "0",
    channels: "Dine-in,Takeaway,Delivery", days: [1,2,3,4,5,6,0], startHour: "0", endHour: "23",
    productIds: "", categories: "", excludedProductIds: "", excludedCategories: "",
    buyQuantity: "2", getQuantity: "1", scheduleEnabled: false, governingTimestamp: "opened"
  });
  const [editingPromotionId, setEditingPromotionId] = useState("");
  const [voucherForm, setVoucherForm] = useState({ code: "", discountType: "fixed", discountValue: "", minimumSpend: "0", maximumDiscount: "", maxRedemptions: "1", expiresAt: "", guestId: "" });
  const [bundleForm, setBundleForm] = useState({ name:"", bundlePrice:"", slot1Name:"Burger", slot1Products:"", slot2Name:"Side", slot2Products:"", slot2Default:"", slot2Swaps:"", slot3Name:"Drink", slot3Products:"", slot3Default:"", slot3Swaps:"" });
  const [waitlist, setWaitlist] = useState([]);
  const [waitForm, setWaitForm] = useState({ guestName: "", phone: "", partySize: "2", zone: "Main Dining", notes: "" });
  const waitPath = () => collection(db, ...base, "waitlist", "records");


  useEffect(() => {
    const listeners = [
      ["guest profiles", profiles(), setGuests],
      ["reservations", path("reservations"), setReservations],
      ["tables", path("tables"), setTables],
      ["guest loyalty ledger", path("loyalty"), setLoyalty],
      ["guest promotions", path("promotions"), setPromotions],
      ["waitlist", waitPath(), setWaitlist]
    ];
    const stops = listeners.map(([label, ref, setter]) => onSnapshot(ref,
      snap => setter(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      err => setError(`Guest Experience access error [${label}]: ${err.code || "unknown"} — ${err.message}`)
    ));
    return () => stops.forEach(stop => stop());
  }, []);

  useEffect(() => {
    const stop = onSnapshot(
      collection(db, "stores", STORE, "sales"),
      snap => {
        setSales(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        setSalesHistoryError("");
        setSalesHistoryLoading(false);
      },
      err => {
        setSalesHistoryError(err.code === "permission-denied"
          ? "Sales history requires Sales → Read permission."
          : "Purchase history is currently unavailable.");
        setSalesHistoryLoading(false);
      }
    );
    return () => stop();
  }, []);


  useEffect(() => onSnapshot(
    collection(db, "stores", STORE, "promotions"),
    snap => setDiscountPromotions(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    err => setError("Discount promotions: " + err.message)
  ), []);

  const guestPurchaseHistory = useMemo(
    () => buildGuestPurchaseHistory(sales),
    [sales]
  );

  const filteredGuests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return guests.filter(g => !q || [g.name, g.phone, g.email].some(v => String(v || "").toLowerCase().includes(q)));
  }, [guests, search]);

  function notify(text) {
    setError("");
    setMessage(text);
  }

  async function submit(action, success) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      notify(success);
    } catch (e) {
      setError(e.message || "The operation could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function addGuest(e) {
    e.preventDefault();
    if (!guestForm.name.trim()) return setError("Enter the guest's name.");
    await submit(() => addDoc(profiles(), {
      ...guestForm, name: guestForm.name.trim(),
      phone: guestForm.phone.trim(), email: guestForm.email.trim(),
      notes: guestForm.notes.trim(), loyaltyPoints: 0,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      createdBy: auth.currentUser?.uid || ""
    }), "Guest profile created.");
    setGuestForm({ name: "", phone: "", email: "", notes: "" });
  }

  async function addReservation(e) {
    e.preventDefault();
    if (!booking.guestName.trim() || !booking.date || !booking.time)
      return setError("Enter the guest name, date and time.");
    const duration = Math.max(30, Number(booking.duration) || 75);
    const start = new Date(`${booking.date}T${booking.time}`).getTime();
    const end = start + duration * 60000;
    if (!Number.isFinite(start)) return setError("Enter a valid reservation date and time.");
    if (booking.table.trim()) {
      const conflict = reservations.find(r => {
        if (r.date !== booking.date || r.table !== booking.table.trim() ||
            ["cancelled", "no_show", "completed"].includes(r.status)) return false;
        const otherStart = new Date(`${r.date}T${r.time || "00:00"}`).getTime();
        const otherEnd = otherStart + Math.max(30, Number(r.duration) || 75) * 60000;
        return start < otherEnd && end > otherStart;
      });
      if (conflict) return setError(`That table is already reserved for ${conflict.guestName} during this time.`);
    }
    await submit(() => addDoc(path("reservations"), {
      ...booking, partySize: Math.max(1, Number(booking.partySize) || 1),
      duration, guestName: booking.guestName.trim(), phone: booking.phone.trim(),
      email: booking.email.trim(), table: booking.table.trim(),
      zone: booking.zone, source: booking.source,
      tags: booking.tags.split(",").map(v => v.trim()).filter(Boolean),
      notes: booking.notes.trim(),
      status: "booked", createdAt: serverTimestamp(),
      createdBy: auth.currentUser?.uid || ""
    }), "Reservation saved.");
    setBooking({ guestName: "", phone: "", email: "", date: "", time: "", duration: "75", partySize: "2", table: "", zone: "Main Dining", source: "walk-in", tags: "", notes: "" });
  }

  async function reservationStatus(item, status) {
    await submit(() => updateDoc(doc(path("reservations"), item.id), {
      status, updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || ""
    }), `Reservation marked ${status}.`);
  }


  async function addToWaitlist(e) {
    e.preventDefault();
    if (!waitForm.guestName.trim()) return setError("Enter the guest name for the waitlist.");
    const partySize = Math.max(1, Number(waitForm.partySize) || 1);
    await submit(() => addDoc(waitPath(), {
      guestName: waitForm.guestName.trim(), phone: waitForm.phone.trim(),
      partySize, zone: waitForm.zone, notes: waitForm.notes.trim(),
      status: "waiting", joinedAt: serverTimestamp(),
      createdBy: auth.currentUser?.uid || ""
    }), "Guest added to the waitlist.");
    setWaitForm({ guestName: "", phone: "", partySize: "2", zone: "Main Dining", notes: "" });
  }

  function estimateWait(entry) {
    const zone = entry.zone || "Main Dining";
    const party = Number(entry.partySize || 2);
    const joined = entry.joinedAt?.toMillis?.() || 0;
    const ahead = waitlist.filter(w => w.status === "waiting" &&
      (w.zone || "Main Dining") === zone &&
      ((w.joinedAt?.toMillis?.() || 0) < joined ||
        ((w.joinedAt?.toMillis?.() || 0) === joined && w.id < entry.id))).length;
    const zoneTables = tables.filter(t => (t.zoneId || "Main Dining") === zone);
    const compatible = zoneTables.filter(t => Number(t.seats || 2) >= party);
    const free = compatible.filter(t => (t.status || "available") === "available").length;
    const occupied = compatible.filter(t =>
      ["occupied", "food_in_progress", "served", "awaiting_payment", "reserved", "dirty"].includes(t.status)
    ).length;
    if (free > ahead) return 0;
    const capacity = Math.max(1, compatible.length);
    // A conservative 25-minute turnover estimate; awaiting-payment tables remain occupied.
    return Math.max(10, Math.ceil((ahead + 1 + Math.max(0, occupied - free)) / capacity) * 25);
  }

  async function updateWaitlist(item, status, table = null) {
    await submit(async () => {
      if (status === "seated") {
        if (!table) throw new Error("Choose an available table before seating this party.");
        const tableRef = doc(path("tables"), table.id);
        const waitRef = doc(waitPath(), item.id);
        await runTransaction(db, async tx => {
          const [tableSnap, waitSnap] = await Promise.all([tx.get(tableRef), tx.get(waitRef)]);
          if (!tableSnap.exists() || tableSnap.data().status !== "available")
            throw new Error("That table is no longer available. Refresh and choose another.");
          if (!waitSnap.exists() || waitSnap.data().status !== "waiting")
            throw new Error("This waitlist entry is no longer waiting.");
          if (Number(tableSnap.data().seats || 2) < Number(item.partySize || 2))
            throw new Error("Selected table is too small for this party.");
          tx.update(tableRef, { status: "occupied", currentGuestName: item.guestName,
            currentGuestCount: Number(item.partySize || 1), seatedAt: serverTimestamp() });
          tx.update(waitRef, { status: "seated", table: table.name, seatedAt: serverTimestamp(),
            updatedAt: serverTimestamp() });
        });
      } else {
        await updateDoc(doc(waitPath(), item.id), { status, updatedAt: serverTimestamp() });
      }
    }, status === "seated" ? `${item.guestName} seated at ${table.name}. Open POS to start the check.` : `Waitlist entry marked ${status.replaceAll("_"," ")}.`);
  }

  async function addTable(e) {
    e.preventDefault();
    if (!tableForm.name.trim()) return setError("Enter a table name or number.");
    const index = tables.length;
    await submit(() => addDoc(path("tables"), {
      name: tableForm.name.trim(),
      seats: Math.max(1, Number(tableForm.seats) || 1),
      status: "available",
      zoneId: floorZone,
      shape: tableForm.shape,
      x: 110 + (index % 5) * 145,
      y: 100 + (Math.floor(index / 5) % 3) * 125,
      width: tableForm.shape === "round" ? 76 : 108,
      height: 66,
      createdAt: serverTimestamp(),
      createdBy: auth.currentUser?.uid || ""
    }), "Table added to the floor plan.");
    setTableForm({ name: "", seats: "2", shape: "round" });
  }

  async function tableStatus(item, status) {
    await submit(() => updateDoc(doc(path("tables"), item.id), {
      status, updatedAt: serverTimestamp(), updatedBy: auth.currentUser?.uid || ""
    }), `${item.name} marked ${status.replaceAll("_", " ")}.`);
  }

  function floorPoint(e) {
    const svg = e.currentTarget;
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.max(42, Math.min(858, (e.clientX - rect.left) * 900 / rect.width)),
      y: Math.max(42, Math.min(478, (e.clientY - rect.top) * 520 / rect.height))
    };
  }

  function startFloorDrag(e, table) {
    if (busy) return;
    e.preventDefault();
    const point = floorPoint(e);
    const x = Number(table.x ?? 110);
    const y = Number(table.y ?? 100);
    setFloorDrag({ id: table.id, x, y, dx: point.x - x, dy: point.y - y });
    e.currentTarget.ownerSVGElement?.setPointerCapture?.(e.pointerId);
  }

  function moveFloorDrag(e) {
    if (!floorDrag) return;
    const point = floorPoint(e);
    const snap = value => Math.round(value / 10) * 10;
    setFloorDrag({
      ...floorDrag,
      x: snap(Math.max(45, Math.min(855, point.x - floorDrag.dx))),
      y: snap(Math.max(45, Math.min(475, point.y - floorDrag.dy)))
    });
  }

  async function finishFloorDrag() {
    if (!floorDrag) return;
    const moved = floorDrag;
    setFloorDrag(null);
    const table = tables.find(t => t.id === moved.id);
    if (!table || (Number(table.x ?? 110) === moved.x && Number(table.y ?? 100) === moved.y)) return;
    await submit(() => updateDoc(doc(path("tables"), moved.id), {
      x: moved.x, y: moved.y,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.uid || ""
    }), `${table.name} position saved.`);
  }

  async function adjustPoints(e) {
    e.preventDefault();
    const change = Number(pointsForm.points);
    const guest = guests.find(g => g.id === pointsForm.guestId);
    if (!guest || !Number.isInteger(change) || change === 0 || !pointsForm.reason.trim())
      return setError("Select a guest, enter a whole-number point adjustment and provide a reason.");
    await submit(() => runTransaction(db, async tx => {
      const guestRef = doc(db, ...base, guest.id);
      const snap = await tx.get(guestRef);
      if (!snap.exists()) throw new Error("Guest profile no longer exists.");
      const before = Number(snap.data().loyaltyPoints || 0);
      const after = before + change;
      if (after < 0) throw new Error("Points balance cannot be negative.");
      const ledgerRef = doc(path("loyalty"));
      tx.update(guestRef, { loyaltyPoints: after, updatedAt: serverTimestamp() });
      tx.set(ledgerRef, {
        guestId: guest.id, guestName: snap.data().name || "",
        change, before, after, reason: pointsForm.reason.trim(),
        createdAt: serverTimestamp(), createdBy: auth.currentUser?.uid || ""
      });
    }), "Loyalty points updated and recorded.");
    setPointsForm({ guestId: "", points: "", reason: "" });
  }


  async function saveDiscountPromotion(e) {
    e.preventDefault();
    const value = Number(promotionForm.discountValue);
    const minimum = Number(promotionForm.minimumSpend || 0);
    const maximum = promotionForm.maximumDiscount === "" ? null : Number(promotionForm.maximumDiscount);
    const priority = Number(promotionForm.priority || 0);

    if (!promotionForm.name.trim() || !Number.isFinite(value) || value <= 0)
      return setError("Enter a promotion name and valid discount.");
    if (promotionForm.discountType === "percentage" && value > 100)
      return setError("Percentage discount cannot exceed 100%.");
    if (!Number.isFinite(minimum) || minimum < 0 ||
        (maximum !== null && (!Number.isFinite(maximum) || maximum <= 0)) ||
        !Number.isFinite(priority))
      return setError("Check the minimum spend, maximum discount and priority.");
    if (promotionForm.startDate && promotionForm.endDate && promotionForm.endDate < promotionForm.startDate)
      return setError("End date cannot be earlier than start date.");

    const user = auth.currentUser;
    if (!user) return setError("Please sign in again.");

    const data = {
      name: promotionForm.name.trim(),
      description: promotionForm.description.trim(),
      discountType: promotionForm.discountType,
      mechanic: promotionForm.discountType,
      discountValue: value,
      minimumSpend: minimum,
      maximumDiscount: maximum,
      startDate: promotionForm.startDate,
      endDate: promotionForm.endDate,
      status: promotionForm.status,
      applicationMode: promotionForm.applicationMode,
      stackable: promotionForm.stackable === true,
      priority,
      channels: promotionForm.channels.split(",").map(v => v.trim()).filter(Boolean),
      productIds: promotionForm.productIds.split(",").map(v => v.trim()).filter(Boolean),
      categories: promotionForm.categories.split(",").map(v => v.trim()).filter(Boolean),
      excludedProductIds: promotionForm.excludedProductIds.split(",").map(v => v.trim()).filter(Boolean),
      excludedCategories: promotionForm.excludedCategories.split(",").map(v => v.trim()).filter(Boolean),
      buyQuantity: Number(promotionForm.buyQuantity), getQuantity: Number(promotionForm.getQuantity),
      schedule: { enabled: promotionForm.scheduleEnabled, days: promotionForm.days, startHour: Number(promotionForm.startHour), endHour: Number(promotionForm.endHour) },
      governingTimestamp: promotionForm.governingTimestamp,
      updatedAt: serverTimestamp(),
      updatedBy: user.uid
    };

    await submit(() => editingPromotionId
      ? updateDoc(doc(db, "stores", STORE, "promotions", editingPromotionId), data)
      : addDoc(collection(db, "stores", STORE, "promotions"), {
          ...data, createdAt: serverTimestamp(), createdBy: user.uid
        }), editingPromotionId ? "Promotion updated." : "Promotion saved.");

    setPromotionForm({
      name: "", description: "", discountType: "fixed", discountValue: "",
      minimumSpend: "0", maximumDiscount: "", startDate: "", endDate: "",
      status: "draft", applicationMode: "manual", stackable: false, priority: "0",
      channels: "Dine-in,Takeaway,Delivery", days: [1,2,3,4,5,6,0], startHour: "0", endHour: "23",
      productIds: "", categories: "", excludedProductIds: "", excludedCategories: "",
      buyQuantity: "2", getQuantity: "1", scheduleEnabled: false, governingTimestamp: "opened"
    });
    setEditingPromotionId("");
  }

  function editDiscountPromotion(p) {
    setEditingPromotionId(p.id);
    setPromotionForm({
      name: p.name || "", description: p.description || "",
      discountType: p.discountType || "fixed",
      discountValue: String(p.discountValue ?? ""),
      minimumSpend: String(p.minimumSpend ?? 0),
      maximumDiscount: p.maximumDiscount == null ? "" : String(p.maximumDiscount),
      startDate: p.startDate || "", endDate: p.endDate || "",
      status: p.status || "draft", applicationMode: p.applicationMode || "manual",
      stackable: p.stackable === true, priority: String(p.priority ?? 0),
      channels: (p.channels || []).join(","), days: p.schedule?.days || [1,2,3,4,5,6,0],
      startHour: String(p.schedule?.startHour ?? 0), endHour: String(p.schedule?.endHour ?? 23),
      productIds: (p.productIds || []).join(","), categories: (p.categories || []).join(","),
      excludedProductIds: (p.excludedProductIds || []).join(","), excludedCategories: (p.excludedCategories || []).join(","),
      buyQuantity: String(p.buyQuantity ?? 2), getQuantity: String(p.getQuantity ?? 1),
      scheduleEnabled: p.schedule?.enabled === true, governingTimestamp: p.governingTimestamp || "opened"
    });
  }

  async function toggleDiscountPromotion(p) {
    await submit(() => updateDoc(doc(db, "stores", STORE, "promotions", p.id), {
      status: p.status === "active" ? "draft" : "active",
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.uid || ""
    }), p.status === "active" ? "Promotion deactivated." : "Promotion activated.");
  }

  async function saveComboBundle(e) {
    e.preventDefault();
    const price=Number(bundleForm.bundlePrice);
    const slots=[
      {name:bundleForm.slot1Name.trim(),required:true,allowedProductIds:bundleForm.slot1Products.split(",").map(v=>v.trim()).filter(Boolean),defaultProductId:"",upcharges:{}},
      {name:bundleForm.slot2Name.trim(),required:true,allowedProductIds:bundleForm.slot2Products.split(",").map(v=>v.trim()).filter(Boolean),defaultProductId:bundleForm.slot2Default.trim(),upcharges:Object.fromEntries(bundleForm.slot2Swaps.split(",").map(v=>v.trim()).filter(Boolean).map(pair=>{const [id,amount]=pair.split(":");return [id.trim(),Number(amount)];}))},
      {name:bundleForm.slot3Name.trim(),required:true,allowedProductIds:bundleForm.slot3Products.split(",").map(v=>v.trim()).filter(Boolean),defaultProductId:bundleForm.slot3Default.trim(),upcharges:Object.fromEntries(bundleForm.slot3Swaps.split(",").map(v=>v.trim()).filter(Boolean).map(pair=>{const [id,amount]=pair.split(":");return [id.trim(),Number(amount)];}))}
    ];
    if(!bundleForm.name.trim()||!Number.isFinite(price)||price<=0||slots.some(slot=>!slot.name||!slot.allowedProductIds.length)) return setError("Enter a bundle name, positive price and allowed product IDs for every required slot.");
    if(slots.slice(1).some(slot=>slot.defaultProductId&&!slot.allowedProductIds.includes(slot.defaultProductId))) return setError("Each default side/drink must be included in its allowed product IDs.");
    await submit(()=>addDoc(collection(db,"stores",STORE,"promotions","bundles","records"),{
      name:bundleForm.name.trim(),bundlePrice:price,slots,status:"draft",
      createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""
    }),"Combo bundle definition saved as draft.");
    setBundleForm({name:"",bundlePrice:"",slot1Name:"Burger",slot1Products:"",slot2Name:"Side",slot2Products:"",slot2Default:"",slot2Swaps:"",slot3Name:"Drink",slot3Products:"",slot3Default:"",slot3Swaps:""});
  }

  async function issuePromoVoucher(e) {
    e.preventDefault();
    const code=voucherForm.code.trim().toUpperCase().replace(/\\s+/g,"");
    const value=Number(voucherForm.discountValue), cap=voucherForm.maximumDiscount===""?null:Number(voucherForm.maximumDiscount);
    const maxRedemptions=Math.max(1,Math.floor(Number(voucherForm.maxRedemptions)||1));
    if(!/^[A-Z0-9-]{5,32}$/.test(code)) return setError("Use a unique code of 5–32 letters, numbers or hyphens.");
    if(!Number.isFinite(value)||value<=0||(voucherForm.discountType==="percentage"&&value>100)) return setError("Enter a valid voucher discount.");
    if(!voucherForm.expiresAt) return setError("Set an expiry date for the voucher.");
    const ref=doc(db,"stores",STORE,"promotions","vouchers","records",code);
    await submit(async()=>{
      await runTransaction(db,async tx=>{
        const existing=await tx.get(ref);
        if(existing.exists()) throw new Error("That voucher code already exists. Choose a unique code.");
        tx.set(ref,{
          code,kind:"promo_voucher",status:"active",discountType:voucherForm.discountType,
          discountValue:value,minimumSpend:Math.max(0,Number(voucherForm.minimumSpend)||0),
          maximumDiscount:cap,maxRedemptions,usedCount:0,usedBy:[],
          expiresAt:new Date(voucherForm.expiresAt+"T23:59:59"),
          guestId:voucherForm.guestId||null,stackable:false,
          createdAt:serverTimestamp(),createdBy:auth.currentUser?.uid||""
        });
      });
    },"Single-use / limited-use voucher issued.");
    setVoucherForm({code:"",discountType:"fixed",discountValue:"",minimumSpend:"0",maximumDiscount:"",maxRedemptions:"1",expiresAt:"",guestId:""});
  }

  async function addCampaign(e) {
    e.preventDefault();
    if (!campaign.name.trim()) return setError("Enter a campaign name.");
    await submit(() => addDoc(path("promotions"), {
      ...campaign, name: campaign.name.trim(),
      description: campaign.description.trim(),
      status: campaign.status, createdAt: serverTimestamp(),
      createdBy: auth.currentUser?.uid || ""
    }), "Promotion campaign saved.");
    setCampaign({ name: "", description: "", startDate: "", endDate: "", status: "draft" });
  }

  return <section className="ge-workspace">
    <header className="ge-heading">
      <div><div className="eyebrow">GUEST RELATIONSHIPS</div>
        <h1>Guest Experience</h1>
        <p className="lead">Reservations, guest profiles, table service and loyalty.</p>
      </div>
      <button className="ge-refresh" onClick={() => { setError(""); notify("Live Firestore sync is active."); }}>
        <RefreshCw size={16}/> Live sync
      </button>
    </header>

    <div className="ge-stats">
      <div><Users/><span>Guest profiles</span><strong>{guests.length}</strong></div>
      <div><CalendarDays/><span>Reservations</span><strong>{reservations.filter(r => ["booked", "arrived"].includes(r.status)).length}</strong></div>
      <div><Armchair/><span>Available tables</span><strong>{tables.filter(t => t.status === "available").length}</strong></div>
      <div><Award/><span>Loyalty members</span><strong>{guests.filter(g => Number(g.loyaltyPoints || 0) > 0).length}</strong></div>
    </div>

    {error && <div className="ge-alert error">{error}</div>}
    {message && <div className="ge-alert success">{message}</div>}

    {tab === "reservations" && <div className="ge-reservations">
      <form className="ge-panel ge-booking-form" onSubmit={addReservation}>
        <h2><CalendarDays size={18}/> New reservation</h2>
        <label>Guest name<input required value={booking.guestName} onChange={e => setBooking({...booking, guestName:e.target.value})}/></label>
        <div className="ge-row">
          <label>Phone<input value={booking.phone} onChange={e => setBooking({...booking, phone:e.target.value})}/></label>
          <label>Email (optional)<input type="email" value={booking.email} onChange={e => setBooking({...booking, email:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Date<input type="date" required value={booking.date} onChange={e => setBooking({...booking, date:e.target.value})}/></label>
          <label>Time<input type="time" required value={booking.time} onChange={e => setBooking({...booking, time:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Party size<input type="number" min="1" value={booking.partySize} onChange={e => setBooking({...booking, partySize:e.target.value})}/></label>
          <label>Duration<select value={booking.duration} onChange={e => setBooking({...booking,duration:e.target.value})}><option value="60">60 minutes</option><option value="75">75 minutes</option><option value="90">90 minutes</option><option value="120">120 minutes</option></select></label>
        </div>
        <div className="ge-row">
          <label>Preferred area<select value={booking.zone} onChange={e => setBooking({...booking,zone:e.target.value})}>{floorZones.map(z => <option key={z}>{z}</option>)}</select></label>
          <label>Table (optional)<input value={booking.table} onChange={e => setBooking({...booking,table:e.target.value})} placeholder="Table name / number"/></label>
        </div>
        <label>Booking source<select value={booking.source} onChange={e => setBooking({...booking,source:e.target.value})}><option value="walk-in">Walk-in</option><option value="phone">Phone</option><option value="facebook">Facebook / Messenger</option><option value="website">Website / Online</option></select></label>
        <label>Tags (comma-separated)<input value={booking.tags} onChange={e => setBooking({...booking,tags:e.target.value})} placeholder="Birthday, high chair, allergy alert"/></label>
        <label>Notes<textarea value={booking.notes} onChange={e => setBooking({...booking, notes:e.target.value})}/></label>
        <button className="ge-primary" disabled={busy}><Plus size={16}/> Save reservation</button>
      </form>
      <div className="ge-panel ge-booking-board">
        <div className="ge-reservation-toolbar">
          <div><h2>Upcoming bookings</h2><p className="ge-note">Chronological service view with arrival alerts.</p></div>
          <div className="ge-view-switch"><button type="button" className={reservationView === "agenda" ? "active" : ""} onClick={() => setReservationView("agenda")}>Agenda</button><button type="button" className={reservationView === "timeline" ? "active" : ""} onClick={() => setReservationView("timeline")}>Table timeline</button></div>
        </div>
        <div className="ge-reservation-filters">
          {[
            ["all","All"],["booked","Confirmed"],["seated","Seated"],["completed","Completed"],["no_show","No-show"],["cancelled","Cancelled"]
          ].map(([value,label]) => <button type="button" key={value} className={reservationFilter === value ? "active" : ""} onClick={() => setReservationFilter(value)}>{label}</button>)}
        </div>
        {reservationView === "agenda" ? <div className="ge-records">
          {reservations.filter(r => reservationFilter === "all" || (reservationFilter === "seated" ? ["arrived","seated"].includes(r.status) : (r.status || "booked") === reservationFilter)).slice().sort((a,b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)).map(r => {
            const start = new Date(`${r.date}T${r.time || "00:00"}`);
            const lateMins = Math.floor((Date.now() - start.getTime()) / 60000);
            const late = ["booked","arrived"].includes(r.status || "booked") && r.date === new Date().toLocaleDateString("en-CA") && lateMins >= 10;
            const canNoShow = late && lateMins >= 15;
            return <article className="ge-record ge-reservation-record" key={r.id}>
              <div className="ge-reservation-main"><strong>{r.guestName}</strong><small>{r.date} · {r.time} · {r.partySize} guest(s) · {r.duration || 75} min</small><small>{r.phone || "No phone"}{r.email ? ` · ${r.email}` : ""}</small><small>{r.zone || "Main Dining"}{r.table ? ` · Table ${r.table}` : ""} · {r.source || "walk-in"}</small>{Array.isArray(r.tags) && r.tags.length > 0 && <div className="ge-booking-tags">{r.tags.map(tag => <span key={tag}>{tag}</span>)}</div>}{r.notes && <small>{r.notes}</small>}{late && <span className="ge-late-flag">Late by {lateMins} min</span>}</div>
              <div className="ge-actions"><span className={`ge-status ${r.status || "booked"}`}>{r.status === "booked" ? "Confirmed" : (r.status || "booked").replace("_"," ")}</span>
                <select aria-label="Reservation status" value={r.status || "booked"} onChange={e => reservationStatus(r,e.target.value)} disabled={busy}>{["booked","arrived","seated","completed","cancelled","no_show"].map(v => <option key={v} value={v}>{v === "booked" ? "Confirmed" : v.replace("_"," ")}</option>)}</select>
                {canNoShow && <button type="button" className="ge-no-show" disabled={busy} onClick={() => reservationStatus(r,"no_show")}>Mark no-show</button>}
              </div>
            </article>;
          })}
          {!reservations.some(r => reservationFilter === "all" || (reservationFilter === "seated" ? ["arrived","seated"].includes(r.status) : (r.status || "booked") === reservationFilter)) && <p className="ge-empty">No bookings in this filter.</p>}
        </div> : <div className="ge-timeline-wrap">
          <label className="ge-timeline-date">Service date<input type="date" value={timelineDate} onChange={e => setTimelineDate(e.target.value)}/></label>
          <div className="ge-timeline"><div className="ge-timeline-head"><span>Table</span>{Array.from({length:13},(_,i) => <span key={i}>{String(i+9).padStart(2,"0")}:00</span>)}</div>
            {tables.slice().sort((a,b) => String(a.name).localeCompare(String(b.name),undefined,{numeric:true})).map(t => <div className="ge-timeline-row" key={t.id}><strong>{t.name}<small>{t.seats || 2} seats</small></strong><div className="ge-timeline-track">{reservations.filter(r => r.date === timelineDate && (r.table === t.name || r.table === t.id) && !["cancelled","no_show"].includes(r.status)).map(r => {const [hh,mm]=String(r.time || "09:00").split(":").map(Number);const left=Math.max(0,Math.min(100,((hh*60+mm-540)/780)*100));const width=Math.max(2,Math.min(100-left,((Number(r.duration)||75)/780)*100));return <div key={r.id} className={`ge-timeline-booking ${r.status || "booked"}`} style={{left:`${left}%`,width:`${width}%`}} title={`${r.guestName} · ${r.time} · ${r.partySize} guests`}>{r.guestName}</div>;})}</div></div>)}
          </div>
          <p className="ge-note">Empty track space indicates unbooked table time. Timeline covers 09:00–22:00; assign a table to place a booking.</p>
        </div>}
      </div>
    </div>}


    {tab === "reservations" && <div className="ge-panel ge-waitlist-panel">
      <div className="ge-reservation-toolbar"><div><h2>Walk-in waitlist</h2><p className="ge-note">Live queue estimates include tables awaiting payment as still occupied.</p></div><strong>{waitlist.filter(w => w.status === "waiting").length} waiting</strong></div>
      <form className="ge-waitlist-form" onSubmit={addToWaitlist}>
        <label>Guest name<input required value={waitForm.guestName} onChange={e => setWaitForm({...waitForm,guestName:e.target.value})}/></label>
        <label>Phone<input value={waitForm.phone} onChange={e => setWaitForm({...waitForm,phone:e.target.value})}/></label>
        <label>Party size<input type="number" min="1" value={waitForm.partySize} onChange={e => setWaitForm({...waitForm,partySize:e.target.value})}/></label>
        <label>Preferred area<select value={waitForm.zone} onChange={e => setWaitForm({...waitForm,zone:e.target.value})}>{floorZones.map(z=><option key={z}>{z}</option>)}</select></label>
        <label>Notes<input value={waitForm.notes} onChange={e => setWaitForm({...waitForm,notes:e.target.value})}/></label>
        <button className="ge-primary" disabled={busy}><Plus size={16}/> Add to queue</button>
      </form>
      <div className="ge-records">{waitlist.filter(w => ["waiting","held"].includes(w.status)).slice().sort((a,b)=>(a.joinedAt?.toMillis?.()||0)-(b.joinedAt?.toMillis?.()||0)).map((w,i)=>{
        const candidates=tables.filter(t=>(t.status||"available")==="available"&&(t.zoneId||"Main Dining")===(w.zone||"Main Dining")&&Number(t.seats||2)>=Number(w.partySize||2)).sort((a,b)=>Number(a.seats||2)-Number(b.seats||2));
        const eta=estimateWait(w);
        return <article className="ge-record ge-wait-record" key={w.id}><div><strong>{i+1}. {w.guestName}</strong><small>{w.partySize} guest(s) · {w.zone} · {w.phone||"No phone"}</small><small>{eta===0?"Table available":`Estimated wait: ${eta} min`}{w.notes?` · ${w.notes}`:""}</small><span className={`ge-status ${w.status}`}>{w.status}</span></div><div className="ge-actions">{w.status==="waiting"&&<><select aria-label="Available table" id={`wait-table-${w.id}`} defaultValue={candidates[0]?.id||""}><option value="">Choose table</option>{candidates.map(t=><option key={t.id} value={t.id}>{t.name} · {t.seats||2} seats</option>)}</select><button type="button" disabled={busy||!candidates.length} onClick={()=>{const id=document.getElementById(`wait-table-${w.id}`)?.value;const chosen=candidates.find(t=>t.id===id);if(chosen)updateWaitlist(w,"seated",chosen);}}>Seat</button><button type="button" disabled={busy} onClick={()=>updateWaitlist(w,"held")}>Hold</button></>}{w.status==="held"&&<button type="button" disabled={busy} onClick={()=>updateWaitlist(w,"waiting")}>Re-queue</button>}<button type="button" disabled={busy} onClick={()=>updateWaitlist(w,"walked_away")}>Walked away</button></div></article>;
      })}{!waitlist.some(w=>["waiting","hold"].includes(w.status))&&<p className="ge-empty">The waitlist is clear.</p>}</div>
    </div>}

    {tab === "guests" && <CustomersHouseAccounts sales={sales} />}


    {tab === "tables" && <div className="ge-floor">
      <div className="ge-panel ge-floor-toolbar">
        <div>
          <h2><Armchair size={18}/> Floor plan</h2>
          <p className="ge-note">Choose a zone, then drag tables to arrange your floor. Positions save automatically when released.</p>
        </div>
        <div className="ge-zone-tabs">
          {floorZones.map(zone => <button type="button" key={zone}
            className={floorZone === zone ? "active" : ""}
            onClick={() => { setFloorZone(zone); setFloorDrag(null); }}>{zone}</button>)}
        </div>
      </div>

      <div className="ge-floor-layout">
        <form className="ge-panel" onSubmit={addTable}>
          <h2><Plus size={18}/> Add table</h2>
          <label>Table name / number
            <input required value={tableForm.name} onChange={e => setTableForm({...tableForm,name:e.target.value})}/>
          </label>
          <label>Seats
            <input type="number" min="1" value={tableForm.seats} onChange={e => setTableForm({...tableForm,seats:e.target.value})}/>
          </label>
          <label>Table shape
            <select value={tableForm.shape} onChange={e => setTableForm({...tableForm,shape:e.target.value})}>
              <option value="round">Round</option><option value="rect">Rectangle</option>
            </select>
          </label>
          <button className="ge-primary" disabled={busy}><Plus size={16}/> Add to {floorZone}</button>
          <p className="ge-note">New tables are placed automatically. Drag them to reposition and snap them to the grid.</p>
          <div className="ge-floor-legend">
            {[
              ["available","Available / Clean"],["occupied","Occupied / Ordering"],
              ["food_in_progress","Food in Progress"],["served","Served / Dining"],
              ["awaiting_payment","Awaiting Payment"],["dirty","Needs Bussing"],
              ["reserved","Reserved"]
            ].map(([key,label]) => <span key={key}><i className={"ge-floor-dot " + key}/>{label}</span>)}
          </div>
        </form>

        <div className="ge-panel ge-floor-canvas-panel">
          <div className="ge-floor-canvas-heading">
            <div><h2>{floorZone}</h2><small>{tables.filter(t => (t.zoneId || "Main Dining") === floorZone).length} tables in this zone</small></div>
            <span className="ge-floor-hint">Drag a table to move it</span>
          </div>
          <svg className="ge-floor-canvas" viewBox="0 0 900 520" role="img"
            aria-label={"Interactive floor plan for " + floorZone}
            onPointerMove={moveFloorDrag} onPointerUp={finishFloorDrag}
            onPointerCancel={finishFloorDrag}>
            <defs><pattern id="ge-floor-grid" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M 20 0 L 0 0 0 20" fill="none" stroke="currentColor" opacity=".09" strokeWidth="1"/>
            </pattern></defs>
            <rect x="0" y="0" width="900" height="520" rx="12" fill="url(#ge-floor-grid)"/>
            <text x="22" y="28" className="ge-floor-zone-label">{floorZone}</text>
            {tables.filter(t => (t.zoneId || "Main Dining") === floorZone).map((t, i) => {
              const x = floorDrag?.id === t.id ? floorDrag.x : Number(t.x ?? (110 + (i % 5) * 145));
              const y = floorDrag?.id === t.id ? floorDrag.y : Number(t.y ?? (100 + (Math.floor(i / 5) % 3) * 125));
              const status = t.status || "available";
              const round = (t.shape || "round") === "round";
              return <g key={t.id} className={"ge-floor-table " + status}
                transform={`translate(${x},${y})`} onPointerDown={e => startFloorDrag(e,t)}>
                {round
                  ? <circle r="38" className="ge-floor-table-shape"/>
                  : <rect x="-54" y="-33" width="108" height="66" rx="10" className="ge-floor-table-shape"/>}
                <text textAnchor="middle" y="-3" className="ge-floor-table-name">{t.name}</text>
                <text textAnchor="middle" y="15" className="ge-floor-table-seats">{t.seats || 2} seats</text>
              </g>;
            })}
            {!tables.some(t => (t.zoneId || "Main Dining") === floorZone) &&
              <text x="450" y="260" textAnchor="middle" className="ge-floor-empty">No tables in this zone yet</text>}
          </svg>
          <div className="ge-floor-table-list">
            {tables.filter(t => (t.zoneId || "Main Dining") === floorZone).map(t =>
              <div className="ge-floor-status-row" key={t.id}>
                <strong>{t.name}</strong><small>{t.seats || 2} seats</small>
                <select value={t.status || "available"} onChange={e => tableStatus(t,e.target.value)} disabled={busy}>
                  {["available","occupied","food_in_progress","served","awaiting_payment","dirty","reserved"].map(status =>
                    <option key={status} value={status}>{status.replaceAll("_"," ")}</option>)}
                </select>
              </div>)}
          </div>
        </div>
      </div>
    </div>}

    {tab === "loyalty" && <LoyaltyRewards guests={guests} sales={sales} loyalty={loyalty} />}

    {tab === "promotions" && <div className="ge-grid">
      <form className="ge-panel" onSubmit={saveDiscountPromotion}>
        <h2><Megaphone size={18}/> {editingPromotionId ? "Edit discount promotion" : "Create discount promotion"}</h2>
        <label>Promotion name<input required value={promotionForm.name} onChange={e => setPromotionForm({...promotionForm,name:e.target.value})}/></label>
        <label>Description<textarea value={promotionForm.description} onChange={e => setPromotionForm({...promotionForm,description:e.target.value})}/></label>
        <div className="ge-row">
          <label>Discount type<select value={promotionForm.discountType} onChange={e => setPromotionForm({...promotionForm,discountType:e.target.value})}><option value="fixed">Fixed amount (₱)</option><option value="percentage">Percentage (%)</option><option value="fixed_price">Fixed final price (₱)</option><option value="bogo">Buy X Get Y</option></select></label>
          <label>Discount value<input type="number" min={promotionForm.discountType === "bogo" ? "0" : "0.01"} step="0.01" required value={promotionForm.discountValue} onChange={e => setPromotionForm({...promotionForm,discountValue:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Minimum spend (₱)<input type="number" min="0" step="0.01" value={promotionForm.minimumSpend} onChange={e => setPromotionForm({...promotionForm,minimumSpend:e.target.value})}/></label>
          <label>Maximum discount (₱)<input type="number" min="0.01" step="0.01" value={promotionForm.maximumDiscount} onChange={e => setPromotionForm({...promotionForm,maximumDiscount:e.target.value})} placeholder="Optional"/></label>
        </div>
        <div className="ge-row">
          <label>Start date<input type="date" value={promotionForm.startDate} onChange={e => setPromotionForm({...promotionForm,startDate:e.target.value})}/></label>
          <label>End date<input type="date" value={promotionForm.endDate} onChange={e => setPromotionForm({...promotionForm,endDate:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Application mode<select value={promotionForm.applicationMode} onChange={e => setPromotionForm({...promotionForm,applicationMode:e.target.value})}><option value="manual">Manual</option><option value="automatic">Automatic</option><option value="both">Both</option></select></label>
          <label>Priority<input type="number" step="1" value={promotionForm.priority} onChange={e => setPromotionForm({...promotionForm,priority:e.target.value})}/></label>
        </div>
        {promotionForm.discountType === "bogo" && <div className="ge-row">
          <label>Buy quantity<input type="number" min="1" value={promotionForm.buyQuantity} onChange={e => setPromotionForm({...promotionForm,buyQuantity:e.target.value})}/></label>
          <label>Get quantity<input type="number" min="1" value={promotionForm.getQuantity} onChange={e => setPromotionForm({...promotionForm,getQuantity:e.target.value})}/></label>
        </div>}
        <label>Allowed channels (comma-separated)<input value={promotionForm.channels} onChange={e => setPromotionForm({...promotionForm,channels:e.target.value})} placeholder="Dine-in,Takeaway"/></label>
        <label>Included product IDs<input value={promotionForm.productIds} onChange={e => setPromotionForm({...promotionForm,productIds:e.target.value})} placeholder="SKU IDs; blank = all"/></label>
        <label>Included categories<input value={promotionForm.categories} onChange={e => setPromotionForm({...promotionForm,categories:e.target.value})} placeholder="Burgers,Shakes"/></label>
        <label>Excluded product IDs<input value={promotionForm.excludedProductIds} onChange={e => setPromotionForm({...promotionForm,excludedProductIds:e.target.value})}/></label>
        <label>Excluded categories<input value={promotionForm.excludedCategories} onChange={e => setPromotionForm({...promotionForm,excludedCategories:e.target.value})}/></label>
        <label><input type="checkbox" checked={promotionForm.scheduleEnabled} onChange={e => setPromotionForm({...promotionForm,scheduleEnabled:e.target.checked})}/> Enable weekly happy-hour schedule</label>
        {promotionForm.scheduleEnabled && <>
          <div className="ge-row">
            <label>Start hour (0–23)<input type="number" min="0" max="23" value={promotionForm.startHour} onChange={e => setPromotionForm({...promotionForm,startHour:e.target.value})}/></label>
            <label>End hour (1–24)<input type="number" min="1" max="24" value={promotionForm.endHour} onChange={e => setPromotionForm({...promotionForm,endHour:e.target.value})}/></label>
          </div>
          <label>Days of week<select multiple value={promotionForm.days.map(String)} onChange={e => setPromotionForm({...promotionForm,days:Array.from(e.target.selectedOptions).map(o=>Number(o.value))})}><option value="1">Monday</option><option value="2">Tuesday</option><option value="3">Wednesday</option><option value="4">Thursday</option><option value="5">Friday</option><option value="6">Saturday</option><option value="0">Sunday</option></select></label>
          <label>Time rule uses<select value={promotionForm.governingTimestamp} onChange={e => setPromotionForm({...promotionForm,governingTimestamp:e.target.value})}><option value="opened">Order opened time</option><option value="paid">Payment time (future checkout integration)</option></select></label>
        </>}
        <label>Status<select value={promotionForm.status} onChange={e => setPromotionForm({...promotionForm,status:e.target.value})}><option value="draft">Draft</option><option value="active">Active</option></select></label>
        <label><input type="checkbox" checked={promotionForm.stackable} onChange={e => setPromotionForm({...promotionForm,stackable:e.target.checked})}/> Can combine with other promotions</label>
        <button className="ge-primary" disabled={busy}>{editingPromotionId ? "Update promotion" : "Save promotion"}</button>
        {editingPromotionId && <button type="button" onClick={() => {setEditingPromotionId("");setPromotionForm({name:"",description:"",discountType:"fixed",discountValue:"",minimumSpend:"0",maximumDiscount:"",startDate:"",endDate:"",status:"draft",applicationMode:"manual",stackable:false,priority:"0"});}}>Cancel edit</button>}
        <p className="ge-note">Firestore permissions restrict promotion changes to managers and owners.</p>
      </form>

      <div className="ge-panel"><h2>Discount promotions</h2>
        {!discountPromotions.length && <p className="ge-empty">No discount promotions yet.</p>}
        <div className="ge-records">{discountPromotions.map(p => <article className="ge-record" key={p.id}>
          <div><strong>{p.name}</strong>
            <small>{p.discountType === "percentage" ? `${p.discountValue}% off` : money(p.discountValue) + " off"}</small>
            <small>{p.applicationMode || "manual"} · Priority {p.priority || 0} · {p.stackable ? "Stackable" : "Not stackable"}</small>
            <small>{p.startDate || "No start date"} – {p.endDate || "No end date"}</small>
            <div className="ge-row"><button type="button" disabled={busy} onClick={() => editDiscountPromotion(p)}>Edit</button><button type="button" disabled={busy} onClick={() => toggleDiscountPromotion(p)}>{p.status === "active" ? "Deactivate" : "Activate"}</button></div>
          </div>
          <span className={`ge-status ${p.status}`}>{p.status}</span>
        </article>)}</div>
      </div>

      <form className="ge-panel" onSubmit={saveComboBundle}>
        <h2>Slot-based combo builder</h2>
        <p className="ge-note">Define required menu slots. Enter allowed inventory product IDs, default selections and swap upcharges as SKU:amount pairs (e.g. loaded-fries:30).</p>
        <label>Combo name<input required value={bundleForm.name} onChange={e=>setBundleForm({...bundleForm,name:e.target.value})} placeholder="Classic Burger Meal"/></label>
        <label>Bundle base price (₱)<input required type="number" min="0.01" step=".01" value={bundleForm.bundlePrice} onChange={e=>setBundleForm({...bundleForm,bundlePrice:e.target.value})}/></label>
        <label>Slot 1 name / allowed burger SKUs<input required value={bundleForm.slot1Name} onChange={e=>setBundleForm({...bundleForm,slot1Name:e.target.value})}/><input required value={bundleForm.slot1Products} onChange={e=>setBundleForm({...bundleForm,slot1Products:e.target.value})} placeholder="classic-burger,signature-burger"/></label>
        <label>Slot 2 name / allowed side SKUs<input value={bundleForm.slot2Name} onChange={e=>setBundleForm({...bundleForm,slot2Name:e.target.value})}/><input required value={bundleForm.slot2Products} onChange={e=>setBundleForm({...bundleForm,slot2Products:e.target.value})} placeholder="regular-fries,loaded-fries,onion-rings"/></label>
        <label>Slot 2 default SKU / swaps<input value={bundleForm.slot2Default} onChange={e=>setBundleForm({...bundleForm,slot2Default:e.target.value})} placeholder="regular-fries"/><input value={bundleForm.slot2Swaps} onChange={e=>setBundleForm({...bundleForm,slot2Swaps:e.target.value})} placeholder="loaded-fries:30,onion-rings:25"/></label>
        <label>Slot 3 name / allowed drink SKUs<input value={bundleForm.slot3Name} onChange={e=>setBundleForm({...bundleForm,slot3Name:e.target.value})}/><input required value={bundleForm.slot3Products} onChange={e=>setBundleForm({...bundleForm,slot3Products:e.target.value})} placeholder="iced-tea,soda,milkshake"/></label>
        <label>Slot 3 default SKU / swaps<input value={bundleForm.slot3Default} onChange={e=>setBundleForm({...bundleForm,slot3Default:e.target.value})} placeholder="iced-tea"/><input value={bundleForm.slot3Swaps} onChange={e=>setBundleForm({...bundleForm,slot3Swaps:e.target.value})} placeholder="milkshake:60"/></label>
        <button className="ge-primary" disabled={busy}>Save combo definition</button>
      </form>
      <form className="ge-panel" onSubmit={issuePromoVoucher}>
        <h2>Issue a promo voucher</h2>
        <p className="ge-note">Create a unique, single-use or capped code. Redemption is checked and consumed atomically with the POS order.</p>
        <label>Unique code<input required value={voucherForm.code} onChange={e=>setVoucherForm({...voucherForm,code:e.target.value.toUpperCase()})} placeholder="BL-8X92K"/></label>
        <div className="ge-row">
          <label>Discount type<select value={voucherForm.discountType} onChange={e=>setVoucherForm({...voucherForm,discountType:e.target.value})}><option value="fixed">Peso discount</option><option value="percentage">Percentage</option></select></label>
          <label>Discount value<input required type="number" min="0.01" step=".01" value={voucherForm.discountValue} onChange={e=>setVoucherForm({...voucherForm,discountValue:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Minimum spend<input type="number" min="0" value={voucherForm.minimumSpend} onChange={e=>setVoucherForm({...voucherForm,minimumSpend:e.target.value})}/></label>
          <label>Maximum discount<input type="number" min="0" value={voucherForm.maximumDiscount} onChange={e=>setVoucherForm({...voucherForm,maximumDiscount:e.target.value})}/></label>
        </div>
        <div className="ge-row">
          <label>Max redemptions<input type="number" min="1" value={voucherForm.maxRedemptions} onChange={e=>setVoucherForm({...voucherForm,maxRedemptions:e.target.value})}/></label>
          <label>Expiry date<input required type="date" value={voucherForm.expiresAt} onChange={e=>setVoucherForm({...voucherForm,expiresAt:e.target.value})}/></label>
        </div>
        <label>Bind to guest (optional)<select value={voucherForm.guestId} onChange={e=>setVoucherForm({...voucherForm,guestId:e.target.value})}><option value="">Any guest</option>{guests.map(g=><option key={g.id} value={g.id}>{g.name} · {g.phone||"no phone"}</option>)}</select></label>
        <button className="ge-primary" disabled={busy}>Issue voucher</button>
      </form>
      <form className="ge-panel" onSubmit={addCampaign}>
        <h2>Legacy campaign records</h2>
        <label>Campaign name<input required value={campaign.name} onChange={e => setCampaign({...campaign,name:e.target.value})}/></label>
        <label>Description<textarea value={campaign.description} onChange={e => setCampaign({...campaign,description:e.target.value})}/></label>
        <div className="ge-row"><label>Start date<input type="date" value={campaign.startDate} onChange={e => setCampaign({...campaign,startDate:e.target.value})}/></label><label>End date<input type="date" value={campaign.endDate} onChange={e => setCampaign({...campaign,endDate:e.target.value})}/></label></div>
        <label>Status<select value={campaign.status} onChange={e => setCampaign({...campaign,status:e.target.value})}><option value="draft">Draft</option><option value="active">Active</option><option value="ended">Ended</option></select></label>
        <button className="ge-primary" disabled={busy}><Plus size={16}/> Save campaign</button>
        <p className="ge-note">Legacy campaign records remain separate from checkout discounts.</p>
        <div className="ge-records">{promotions.map(p => <article className="ge-record" key={p.id}><div><strong>{p.name}</strong><small>{p.description}</small></div><span className={`ge-status ${p.status}`}>{p.status}</span></article>)}</div>
      </form>
    </div>}
  </section>;
}
