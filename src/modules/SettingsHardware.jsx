import React, { useEffect, useMemo, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, onSnapshot, query, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { Building2, Save, Printer, Monitor, Wifi, Download, Upload, Plus, Trash2, RefreshCw, ShieldAlert, Smartphone, Clock3 } from "lucide-react";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const DEFAULTS = {
  storeName: "BURGR LABB", legalName: "", branchName: "Main Branch", address: "", phone: "", email: "", socialsUrl: "", logoDataUrl: "",
  openingTime: "10:00", closingTime: "02:00", businessDayCutoff: "04:00", timezone: "Asia/Manila", currency: "PHP", dateFormat: "DD/MM/YYYY",
  orderTypes: ["dine_in","takeout","delivery","pickup"], receiptHeader: "", receiptFooter: "Thank you for supporting BURGR LABB!", paperWidth: "80", printFeedbackQr: false, feedbackQrUrl: "",
  taxRegime: "non_vat", taxRate: 3, taxDisplay: "inclusive", invoicePermit: "", invoiceMin: "", invoiceSerial: "", invoicePrefix: "SI-", nextInvoiceNumber: 1,
  serviceChargeEnabled: false, serviceCharge: 0, serviceChargeAfterDiscount: true, seniorPwdDiscount: 20, qualifiedPaxSplit: true,
  birAccreditation: "", tin: "", invoiceDisclosure: "This serves as your Official Receipt / Sales Invoice.", nonOfficialBillOut: true,
  autoPrintPaid: false, promptBeforePrint: true, receiptCopies: 1, boldKitchenModifiers: true,
  drawerMode: "printer_kick", drawerPulseMs: 100, drawerCashOnly: true, managerPinForNoSale: true,
  kdsGreenMinutes: 6, kdsYellowMinutes: 10, kdsNewChime: true, kdsRushAlert: true, kdsTapBump: true, kdsDoubleTapRecall: true,
  kdsAllDayCount: true, kdsDarkMode: true, kdsGridDensity: 4, kdsAutoDim: false, kdsDimStart: "22:00", kdsWakeTime: "08:00",
  offlineMode: "queue_when_offline", conflictPolicy: "flag_for_review", branchCode: "MAIN"
};
const emptyPrinter = () => ({ id: crypto.randomUUID(), name: "", connection: "lan", address: "", role: "counter", categories: ["all"], fallbackId: "", enabled: true });
const emptyStation = () => ({ id: crypto.randomUUID(), name: "Grill Station", role: "grill", categories: ["grill"], slaGreen: 6, slaYellow: 10, enabled: true });
const labels = { dine_in: "Dine-In", takeout: "Takeout", delivery: "Delivery", pickup: "Pickup" };
const stations = ["Grill","Fryer","Drinks/Shakes","Expediter"];
const safeJson = value => JSON.stringify(value, null, 2);

function Field({ label, value, onChange, type = "text", ...props }) {
  return <label className="as-field"><span>{label}</span><input type={type} value={value ?? ""} onChange={e => onChange(type === "number" ? Number(e.target.value) : e.target.value)} {...props}/></label>;
}
function Select({ label, value, onChange, options }) {
  return <label className="as-field"><span>{label}</span><select value={value} onChange={e => onChange(e.target.value)}>{options.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
}
function Check({ label, checked, onChange }) {
  return <label className="as-check"><input type="checkbox" checked={!!checked} onChange={e => onChange(e.target.checked)}/>{label}</label>;
}

export default function SettingsHardware() {
  const user = auth.currentUser;
  const [settings, setSettings] = useState(DEFAULTS);
  const [printers, setPrinters] = useState([]);
  const [screens, setScreens] = useState([]);
  const [devices, setDevices] = useState([]);
  const [tab, setTab] = useState("store");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [hasTransactions, setHasTransactions] = useState(false);
  const [deviceId] = useState(() => {
    const key = "burgr-device-id";
    let id = localStorage.getItem(key);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(key, id); }
    return id;
  });
  const [deviceName, setDeviceName] = useState(() => localStorage.getItem("burgr-device-name") || "Counter-POS-1");

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(doc(db, ...ROOT, "settings", "profile"), snap => {
      if (snap.exists()) {
        const data = snap.data();
        setSettings({ ...DEFAULTS, ...data });
        setPrinters(Array.isArray(data.printers) ? data.printers : []);
        setScreens(Array.isArray(data.kdsScreens) ? data.kdsScreens : []);
      }
    }, e => setMessage("Settings load failed: " + e.message));
    const unsubDevices = onSnapshot(collection(db, ...ROOT, "settings", "devices", "records"), snap =>
      setDevices(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
    getDocs(query(collection(db, ...ROOT, "sales"), limit(1)))
      .then(s => setHasTransactions(!s.empty)).catch(() => {});
    const heartbeat = async () => {
      try {
        const deviceRef = doc(db, ...ROOT, "settings", "devices", "records", deviceId);
        const existing = await getDoc(deviceRef);
        if (existing.exists() && existing.data().revoked === true) {
          setMessage("This terminal has been revoked. It will not register another heartbeat.");
          return;
        }
        await setDoc(deviceRef, {
          name: deviceName, deviceType: "browser-pwa", status: navigator.onLine ? "online" : "offline",
          lastSyncAt: serverTimestamp(), appVersion: "0.1.0", queuedOfflineOrders: 0,
          userUid: user.uid, userAgent: navigator.userAgent.slice(0, 180)
        }, { merge: true });
      } catch (e) { setMessage("Device heartbeat could not sync: " + e.message); }
    };
    heartbeat();
    const online = () => heartbeat();
    window.addEventListener("online", online);
    const timer = window.setInterval(heartbeat, 60000);
    return () => { unsub(); unsubDevices(); window.removeEventListener("online", online); window.clearInterval(timer); };
  }, [user, deviceId, deviceName]);

  const patch = (key, value) => setSettings(s => ({ ...s, [key]: value }));
  const audit = async (action, summary) => {
    await setDoc(doc(collection(db, ...ROOT, "auditLogs")), {
      action, entityType: "settings", entityId: "profile", summary,
      actorUid: user.uid, actorEmail: user.email || "", createdAt: serverTimestamp()
    });
  };
  async function save() {
    setBusy(true); setMessage("");
    try {
      const taxRate = Number(settings.taxRate);
      const serviceCharge = Number(settings.serviceCharge);
      const nextNumber = Number(settings.nextInvoiceNumber);
      if (![0,3,12].includes(taxRate)) throw new Error("Select a supported tax rate: 0%, 3%, or 12%.");
      if (serviceCharge < 0 || serviceCharge > 100 || nextNumber < 1) throw new Error("Check service charge and invoice sequence values.");
      if (settings.kdsGreenMinutes < 0 || Number(settings.kdsYellowMinutes) <= Number(settings.kdsGreenMinutes)) throw new Error("Yellow SLA must be greater than green SLA.");
      if (hasTransactions && Number(settings.nextInvoiceNumber) !== Number((await getDoc(doc(db, ...ROOT, "settings", "profile"))).data()?.nextInvoiceNumber ?? settings.nextInvoiceNumber)) {
        throw new Error("Invoice numbering is locked after the first transaction. Contact your accountant / BIR-accredited provider before changing it.");
      }
      await setDoc(doc(db, ...ROOT, "settings", "profile"), {
        ...settings, taxRate, serviceCharge, nextInvoiceNumber: nextNumber,
        printers, kdsScreens: screens, updatedAt: serverTimestamp(), updatedBy: user.uid
      }, { merge: true });
      await audit("settings_hardware_updated", "Updated store, compliance, printer, KDS and device configuration");
      setMessage("Settings saved to the store configuration.");
    } catch (e) { setMessage("Save failed: " + e.message); }
    finally { setBusy(false); }
  }
  function exportJson() {
    const blob = new Blob([safeJson({ schemaVersion: 1, exportedAt: new Date().toISOString(), storeId: STORE, settings, printers, kdsScreens: screens })], { type: "application/json" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a");
    a.href = url; a.download = "burgr-labb-settings-hardware.json"; a.click(); URL.revokeObjectURL(url);
    audit("settings_backup_exported", "Exported settings and hardware configuration JSON").catch(() => {});
  }
  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (data.storeId !== STORE || !data.settings || data.schemaVersion !== 1) throw new Error("This is not a supported BURGR LABB settings backup.");
      setSettings({ ...DEFAULTS, ...data.settings });
      setPrinters(Array.isArray(data.printers) ? data.printers : []);
      setScreens(Array.isArray(data.kdsScreens) ? data.kdsScreens : []);
      setMessage("Backup loaded for review. Press Save settings to apply it.");
    } catch (e) { setMessage("Import failed: " + e.message); }
  }
  function testSlip(printer) {
    const win = window.open("", "_blank");
    if (!win) { setMessage("Allow pop-ups to open the printer test slip."); return; }
    win.document.write("<!doctype html><html><head><title>Printer Test</title><style>@page{size:" + (settings.paperWidth === "58" ? "58mm" : "80mm") + " auto;margin:3mm}body{font:12px monospace;text-align:center}hr{border:0;border-top:1px dashed}</style></head><body><h2>" +
      String(settings.storeName || "BURGR LABB").replace(/[&<>]/g, "") + "</h2><hr><b>PRINTER TEST SLIP</b><p>" +
      String(printer.name || "Printer").replace(/[&<>]/g, "") + "</p><p>Connection: " + printer.connection.toUpperCase() +
      "</p><p>" + new Date().toLocaleString("en-PH", { timeZone: settings.timezone || "Asia/Manila" }) +
      "</p><hr><p>Browser print test only</p><script>window.onload=()=>window.print()<\/script></body></html>");
    win.document.close();
    audit("printer_test_slip_requested", "Opened browser print test for " + (printer.name || printer.id)).catch(() => {});
  }
  async function revokeDevice(device) {
    if (!window.confirm("Revoke " + (device.name || device.id) + "? This marks the registered device as revoked; it does not remotely erase its local data.")) return;
    try {
      await updateDoc(doc(db, ...ROOT, "settings", "devices", "records", device.id), { revoked: true, status: "revoked", revokedAt: serverTimestamp(), revokedBy: user.uid });
      await audit("device_revoked", "Revoked device " + device.id);
      setMessage("Device marked revoked. Re-authentication and remote wipe are not provided by this PWA.");
    } catch (e) { setMessage("Could not revoke device: " + e.message); }
  }
  const tabs = [["store","Store profile"],["tax","Tax & compliance"],["printers","Printers & drawer"],["kds","KDS screens"],["devices","Devices & offline"],["backup","Backup / restore"]];
  return <div className="as-workspace as-admin">
    <header className="as-heading"><div><h2>Settings & Hardware</h2><p>Store operations, tax configuration, print routing, kitchen screens and device readiness.</p></div><span className="as-live"><Building2 size={16}/> Owner access</span></header>
    {message && <div className="as-alert">{message}</div>}
    <nav className="as-tabs">{tabs.map(([id,label]) => <button key={id} className={tab===id?"active":""} onClick={()=>setTab(id)}>{label}</button>)}</nav>
    {tab==="store" && <section className="as-panel">
      <h3>Store identity & contact</h3><div className="as-form-grid">
        <Field label="Store / branch name" value={settings.storeName} onChange={v=>patch("storeName",v)}/>
        <Field label="Legal registered name" value={settings.legalName} onChange={v=>patch("legalName",v)}/>
        <Field label="Branch label" value={settings.branchName} onChange={v=>patch("branchName",v)}/>
        <Field label="Contact number" value={settings.phone} onChange={v=>patch("phone",v)}/>
        <Field label="Email" type="email" value={settings.email} onChange={v=>patch("email",v)}/>
        <Field label="Social / Messenger / QR URL" value={settings.socialsUrl} onChange={v=>patch("socialsUrl",v)}/>
        <Field label="Full street address" value={settings.address} onChange={v=>patch("address",v)}/>
        <Field label="Branch logo data URL (SVG/PNG)" value={settings.logoDataUrl} onChange={v=>patch("logoDataUrl",v)}/>
      </div>
      <h3>Operating hours & business day</h3><div className="as-form-grid">
        <Field label="Opens" type="time" value={settings.openingTime} onChange={v=>patch("openingTime",v)}/>
        <Field label="Closes" type="time" value={settings.closingTime} onChange={v=>patch("closingTime",v)}/>
        <Field label="Business-day cutoff" type="time" value={settings.businessDayCutoff} onChange={v=>patch("businessDayCutoff",v)}/>
        <Select label="Timezone" value={settings.timezone} onChange={v=>patch("timezone",v)} options={[["Asia/Manila","Asia/Manila (Philippines)"],["UTC","UTC"]]}/>
        <Select label="Currency" value={settings.currency} onChange={v=>patch("currency",v)} options={[["PHP","PHP / ₱"]]}/>
        <Select label="Date format" value={settings.dateFormat} onChange={v=>patch("dateFormat",v)} options={[["DD/MM/YYYY","DD/MM/YYYY"],["MM/DD/YYYY","MM/DD/YYYY"],["YYYY-MM-DD","YYYY-MM-DD"]]}/>
      </div>
      <h3>Enabled order types</h3><div className="as-check-grid">{Object.entries(labels).map(([k,v])=><Check key={k} label={v} checked={settings.orderTypes.includes(k)} onChange={yes=>patch("orderTypes",yes?[...settings.orderTypes,k]:settings.orderTypes.filter(x=>x!==k))}/>)}</div>
      <h3>Receipt layout</h3><div className="as-form-grid">
        <Field label="Receipt header" value={settings.receiptHeader} onChange={v=>patch("receiptHeader",v)}/>
        <Field label="Receipt footer" value={settings.receiptFooter} onChange={v=>patch("receiptFooter",v)}/>
        <Select label="Paper width" value={settings.paperWidth} onChange={v=>patch("paperWidth",v)} options={[["58","58 mm"],["80","80 mm"]]}/>
        <Check label="Print loyalty / feedback QR" checked={settings.printFeedbackQr} onChange={v=>patch("printFeedbackQr",v)}/>
        <Field label="Loyalty / feedback QR URL" value={settings.feedbackQrUrl} onChange={v=>patch("feedbackQrUrl",v)}/>
      </div>
    </section>}
    {tab==="tax" && <section className="as-panel">
      <h3>Tax regime & display</h3><div className="as-form-grid">
        <Select label="Tax regime" value={settings.taxRegime} onChange={v=>{patch("taxRegime",v);patch("taxRate",v==="vat"?12:v==="non_vat"?3:0)}} options={[["vat","VAT-registered (12%)"],["non_vat","Non-VAT / percentage tax (3%)"],["exempt","VAT-exempt"]]}/>
        <Select label="Tax rate" value={String(settings.taxRate)} onChange={v=>patch("taxRate",Number(v))} options={[["12","12%"],["3","3%"],["0","0%"]]}/>
        <Select label="Tax display" value={settings.taxDisplay} onChange={v=>patch("taxDisplay",v)} options={[["inclusive","Tax-inclusive"],["exclusive","Tax-exclusive"]]}/>
        <Field label="Invoice prefix" value={settings.invoicePrefix} onChange={v=>patch("invoicePrefix",v)}/>
        <Field label="Next invoice number" type="number" min="1" value={settings.nextInvoiceNumber} onChange={v=>patch("nextInvoiceNumber",v)} disabled={hasTransactions}/>
        <Field label="PTU / MIN / serial number" value={settings.invoiceSerial} onChange={v=>patch("invoiceSerial",v)}/>
        <Field label="Permit to Use reference" value={settings.invoicePermit} onChange={v=>patch("invoicePermit",v)}/>
        <Field label="Machine Identification Number" value={settings.invoiceMin} onChange={v=>patch("invoiceMin",v)}/>
      </div>
      {hasTransactions && <p className="as-note"><ShieldAlert size={14}/> Invoice sequence editing is locked because sales already exist in this store.</p>}
      <h3>Service charge & discounts</h3><div className="as-check-grid">
        <Check label="Enable dine-in service charge" checked={settings.serviceChargeEnabled} onChange={v=>patch("serviceChargeEnabled",v)}/>
        <Check label="Apply service charge after discounts" checked={settings.serviceChargeAfterDiscount} onChange={v=>patch("serviceChargeAfterDiscount",v)}/>
        <Check label="Auto-split qualified senior / PWD pax" checked={settings.qualifiedPaxSplit} onChange={v=>patch("qualifiedPaxSplit",v)}/>
      </div><div className="as-form-grid">
        <Field label="Service charge (%)" type="number" min="0" max="100" value={settings.serviceCharge} onChange={v=>patch("serviceCharge",v)}/>
        <Field label="Senior / PWD discount (%)" type="number" min="0" max="100" value={settings.seniorPwdDiscount} onChange={v=>patch("seniorPwdDiscount",v)}/>
      </div>
      <h3>BIR & invoice disclosure</h3><div className="as-form-grid">
        <Field label="BIR accreditation details" value={settings.birAccreditation} onChange={v=>patch("birAccreditation",v)}/>
        <Field label="TIN" value={settings.tin} onChange={v=>patch("tin",v)}/>
        <Field label="Invoice disclosure" value={settings.invoiceDisclosure} onChange={v=>patch("invoiceDisclosure",v)}/>
        <Check label="Allow non-official bill-out slips before payment" checked={settings.nonOfficialBillOut} onChange={v=>patch("nonOfficialBillOut",v)}/>
      </div>
      <p className="as-note">Configuration only: these fields do not certify BIR compliance or authorize invoice issuance. Have the approved invoice format, numbering and tax treatment validated with your accountant and BIR requirements before live use.</p>
    </section>}
    {tab==="printers" && <section className="as-panel">
      <div className="as-heading"><div><h3><Printer size={18}/> Printer registry & routing</h3><p>Save device details and station routes. Browser test slips open the system print dialog; they do not prove LAN, USB or Bluetooth connectivity.</p></div><button className="as-primary" type="button" onClick={()=>setPrinters(p=>[...p,emptyPrinter()])}><Plus size={15}/> Add printer</button></div>
      {printers.map((p,i)=><article className="as-member" key={p.id}>
        <div className="as-form-grid">
          <Field label="Printer name" value={p.name} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,name:v}:x))}/>
          <Select label="Connection" value={p.connection} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,connection:v}:x))} options={[["lan","LAN / Ethernet"],["usb","USB"],["bluetooth","Bluetooth"]]}/>
          <Field label="IP / address / device hint" value={p.address} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,address:v}:x))}/>
          <Select label="Printer role" value={p.role} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,role:v}:x))} options={[["counter","Counter receipt"],["kitchen","Kitchen chit"],["fallback","Fallback"]]}/>
          <Select label="Fallback printer" value={p.fallbackId} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,fallbackId:v}:x))} options={[["","None"],...printers.filter(x=>x.id!==p.id).map(x=>[x.id,x.name||"Unnamed printer"])]}/>
        </div>
        <div className="as-member-top"><Check label="Enabled" checked={p.enabled} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,enabled:v}:x))}/><button className="as-secondary" type="button" onClick={()=>testSlip(p)}>Print test slip</button><button className="as-secondary" type="button" onClick={()=>setPrinters(a=>a.filter(x=>x.id!==p.id))}><Trash2 size={14}/> Remove</button></div>
        {p.role==="kitchen" && <div className="as-check-grid">{stations.map(s=><Check key={s} label={s} checked={(p.categories||[]).includes(s.toLowerCase())} onChange={v=>setPrinters(a=>a.map((x,n)=>n===i?{...x,categories:v?[...(x.categories||[]),s.toLowerCase()]:x.categories.filter(y=>y!==s.toLowerCase())}:x))}/>)}</div>}
      </article>)}
      <h3>Print behavior & cash drawer</h3><div className="as-check-grid">
        <Check label="Auto-print customer receipt on pay" checked={settings.autoPrintPaid} onChange={v=>patch("autoPrintPaid",v)}/>
        <Check label="Prompt before printing" checked={settings.promptBeforePrint} onChange={v=>patch("promptBeforePrint",v)}/>
        <Check label="Large bold kitchen modifiers" checked={settings.boldKitchenModifiers} onChange={v=>patch("boldKitchenModifiers",v)}/>
        <Check label="Open drawer only for cash / change due" checked={settings.drawerCashOnly} onChange={v=>patch("drawerCashOnly",v)}/>
        <Check label="Manager PIN required for No-Sale opens" checked={settings.managerPinForNoSale} onChange={v=>patch("managerPinForNoSale",v)}/>
      </div><div className="as-form-grid">
        <Field label="Receipt copies" type="number" min="1" max="5" value={settings.receiptCopies} onChange={v=>patch("receiptCopies",v)}/>
        <Select label="Drawer kick connection" value={settings.drawerMode} onChange={v=>patch("drawerMode",v)} options={[["printer_kick","RJ11/RJ12 via receipt printer"],["manual","Manual key"],["not_connected","Not connected"]]}/>
        <Field label="Kick pulse (ms)" type="number" min="50" max="500" value={settings.drawerPulseMs} onChange={v=>patch("drawerPulseMs",v)}/>
      </div>
      <p className="as-note">Actual printer routing, ESC/POS commands and drawer pulse require a supported local bridge, driver or device integration. No-Sale opens should be wired to manager PIN and Audit Log before use.</p>
    </section>}
    {tab==="kds" && <section className="as-panel">
      <div className="as-heading"><div><h3><Monitor size={18}/> Kitchen display profiles</h3><p>Define per-screen station filters and service-level thresholds.</p></div><button className="as-primary" onClick={()=>setScreens(s=>[...s,emptyStation()])}><Plus size={15}/> Add KDS screen</button></div>
      {screens.map((s,i)=><article className="as-member" key={s.id}>
        <div className="as-form-grid"><Field label="Screen name" value={s.name} onChange={v=>setScreens(a=>a.map((x,n)=>n===i?{...x,name:v}:x))}/>
          <Select label="Role" value={s.role} onChange={v=>setScreens(a=>a.map((x,n)=>n===i?{...x,role:v}:x))} options={[["grill","Grill Station"],["fryer","Fryer & Sides"],["drinks","Drink Bar"],["expediter","All-Day Expediter"]]}/>
          <Field label="Green SLA (minutes)" type="number" value={s.slaGreen} onChange={v=>setScreens(a=>a.map((x,n)=>n===i?{...x,slaGreen:v}:x))}/>
          <Field label="Yellow SLA (minutes)" type="number" value={s.slaYellow} onChange={v=>setScreens(a=>a.map((x,n)=>n===i?{...x,slaYellow:v}:x))}/>
        </div><div className="as-member-top"><Check label="Enabled" checked={s.enabled} onChange={v=>setScreens(a=>a.map((x,n)=>n===i?{...x,enabled:v}:x))}/><button className="as-secondary" onClick={()=>setScreens(a=>a.filter(x=>x.id!==s.id))}><Trash2 size={14}/> Remove</button></div>
      </article>)}
      <h3>Kitchen-wide behavior</h3><div className="as-check-grid">
        <Check label="New order chime" checked={settings.kdsNewChime} onChange={v=>patch("kdsNewChime",v)}/>
        <Check label="Rush / allergy alert sound" checked={settings.kdsRushAlert} onChange={v=>patch("kdsRushAlert",v)}/>
        <Check label="Tap to bump item" checked={settings.kdsTapBump} onChange={v=>patch("kdsTapBump",v)}/>
        <Check label="Double-tap to recall last served ticket" checked={settings.kdsDoubleTapRecall} onChange={v=>patch("kdsDoubleTapRecall",v)}/>
        <Check label="All-day count sidebar" checked={settings.kdsAllDayCount} onChange={v=>patch("kdsAllDayCount",v)}/>
        <Check label="High-contrast dark mode" checked={settings.kdsDarkMode} onChange={v=>patch("kdsDarkMode",v)}/>
        <Check label="Auto-dim schedule" checked={settings.kdsAutoDim} onChange={v=>patch("kdsAutoDim",v)}/>
      </div><div className="as-form-grid">
        <Select label="Ticket grid density" value={String(settings.kdsGridDensity)} onChange={v=>patch("kdsGridDensity",Number(v))} options={[["4","4 tickets per row"],["6","6 tickets per row"]]}/>
        <Field label="Auto-dim start" type="time" value={settings.kdsDimStart} onChange={v=>patch("kdsDimStart",v)}/>
        <Field label="Wake time" type="time" value={settings.kdsWakeTime} onChange={v=>patch("kdsWakeTime",v)}/>
      </div>
    </section>}
    {tab==="devices" && <section className="as-panel">
      <h3><Smartphone size={18}/> Registered terminals & sync health</h3>
      <div className="as-form-grid"><Field label="This device name" value={deviceName} onChange={v=>{setDeviceName(v);localStorage.setItem("burgr-device-name",v)}}/><div className="as-status-grid"><div><strong>Network</strong><span>{navigator.onLine?"Online":"Offline"}</span></div><div><strong>Device ID</strong><span>{deviceId.slice(0,12)}…</span></div></div></div>
      {devices.map(d=><article className="as-log" key={d.id}><div><strong>{d.name||d.id}</strong><small>{d.deviceType||"terminal"} · {d.status||"unknown"} · {d.appVersion||"version unknown"}</small></div><p>Last sync: {d.lastSyncAt?.toDate?d.lastSyncAt.toDate().toLocaleString("en-PH",{timeZone:"Asia/Manila"}):"Not recorded"} · Queued offline orders: {d.queuedOfflineOrders||0}</p>{d.id!==deviceId && !d.revoked && <button className="as-secondary" onClick={()=>revokeDevice(d)}>Revoke device</button>}{d.revoked&&<small>Revoked flag set</small>}</article>)}
      <h3>Offline & branch readiness</h3><div className="as-form-grid">
        <Select label="Offline behavior" value={settings.offlineMode} onChange={v=>patch("offlineMode",v)} options={[["queue_when_offline","Queue supported writes when offline (not yet wired)"],["online_only","Online-only operation"]]}/>
        <Select label="Conflict handling" value={settings.conflictPolicy} onChange={v=>patch("conflictPolicy",v)} options={[["flag_for_review","Flag conflicts for manager review"],["last_write_wins","Last write wins (not recommended)"]]}/>
        <Field label="Branch code" value={settings.branchCode} onChange={v=>patch("branchCode",v)}/>
      </div>
      <p className="as-note"><Wifi size={14}/> Device heartbeat is registered when this owner screen is open and connected. Offline order queues, IndexedDB menu/PIN caching, chronological replay, LAN KDS, HQ push and inter-branch stock transfers are not enabled by these settings. PIN hashes are deliberately not exported or cached in this browser module.</p>
    </section>}
    {tab==="backup" && <section className="as-panel">
      <h3><Download size={18}/> Settings & hardware backup</h3><p>Export or restore store profile, tax, receipt, printer routing, KDS and branch configuration. Operational sales and employee records are not included.</p>
      <div className="as-member-top"><button className="as-primary" onClick={exportJson}><Download size={15}/> Export settings JSON</button><label className="as-secondary"><Upload size={15}/> Import JSON<input type="file" accept="application/json,.json" hidden onChange={e=>e.target.files?.[0]&&importJson(e.target.files[0])}/></label></div>
      <p className="as-note">Import loads a preview into this form. Review it, then press Save settings. Keep backups secure; this file contains business, tax and device configuration.</p>
    </section>}
    <footer className="as-savebar"><span>Changes are local until saved. Store settings are owner-only.</span><button className="as-primary" disabled={busy} onClick={save}>{busy?<RefreshCw size={15}/>:<Save size={15}/>} Save settings</button></footer>
  </div>;
}
