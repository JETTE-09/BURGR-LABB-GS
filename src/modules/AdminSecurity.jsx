import React, { useEffect, useMemo, useState } from "react";
import {
  collection, doc, getDoc, getDocs, onSnapshot, orderBy, limit,
  query, serverTimestamp, setDoc
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { buildAuditRecord } from "../services/auditRecords.js";
import {
  ShieldCheck, ClipboardList, Settings, FileDown, Save,
  Search, RefreshCw, Lock, Printer, Database, Users
} from "lucide-react";

const STORE = STORE_ID;
const ROOT = STORE_ROOT;
const MODULES = ["sales", "kitchen", "guests", "inventory", "purchasing", "finance", "workforce"];
const ACTIONS = ["view", "create", "edit", "delete", "approve", "export"];

const roleTemplates = {
  manager: {
    label: "Manager",
    permissions: ["sales","kitchen","guests","inventory","purchasing","finance","workforce"],
    write: ["sales","kitchen","guests","inventory","purchasing","finance","workforce"],
    auditRead: true
  },
  shift_lead: {
    label: "Shift Lead",
    permissions: ["sales","kitchen","guests","inventory","purchasing","workforce"],
    write: ["sales","kitchen","guests","workforce"],
    auditRead: false
  },
  cashier: {
    label: "Cashier / FOH",
    permissions: ["sales","guests","kitchen","inventory"],
    write: ["sales","guests","kitchen"],
    auditRead: false
  },
  kitchen: {
    label: "Kitchen",
    permissions: ["kitchen","inventory"],
    write: ["kitchen"],
    auditRead: false
  },
  accountant: {
    label: "Accountant",
    permissions: ["finance","sales","purchasing","inventory"],
    write: [],
    auditRead: true
  },
  staff: {
    label: "Staff",
    permissions: ["sales","kitchen"],
    write: [],
    auditRead: false
  }
};

function makePermissions(role) {
  const t = roleTemplates[role] || roleTemplates.staff;
  const p = {};
  MODULES.forEach(m => p[m] = {
    read: t.permissions.includes(m),
    write: t.write.includes(m)
  });
  p.admin = { auditRead: !!t.auditRead };
  return p;
}

function makeActionPermissions(role) {
  const p = {};
  MODULES.forEach(m => {
    const base = makePermissions(role)[m];
    p[m] = {
      view: base.read, create: base.write, edit: base.write,
      delete: false, approve: false, export: role === "manager" || role === "accountant"
    };
  });
  return p;
}

function csvCell(value) {
  const s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return '"' + String(s ?? "").replace(/"/g, '""') + '"';
}

function downloadCSV(filename, rows) {
  const csv = rows.map(row => row.map(csvCell).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function dateLabel(value) {
  if (!value) return "—";
  const d = value?.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

const paths = [
  ["members", "stores/burgr-labb/members"],
  ["sales", "stores/burgr-labb/sales"],
  ["kitchen", "stores/burgr-labb/kitchen"],
  ["inventory", "stores/burgr-labb/inventory"],
  ["purchase_orders", "stores/burgr-labb/purchasing/orders/records"],
  ["shifts", "stores/burgr-labb/workforce/shifts/records"],
  ["attendance", "stores/burgr-labb/workforce/attendance/records"],
  ["expenses", "stores/burgr-labb/finance/expenses/records"],
  ["cash_sessions", "stores/burgr-labb/finance/cashSessions/records"],
  ["audit_logs", "stores/burgr-labb/auditLogs"],
  ["store_settings", "stores/burgr-labb/settings"]
];

export default function AdminSecurity({ initialTab = "roles" }) {
  const user = auth.currentUser;
  const [tab, setTab] = useState(initialTab);
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [members, setMembers] = useState([]);
  const [logs, setLogs] = useState([]);
  const [profile, setProfile] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditType, setAuditType] = useState("all");
  const [auditFrom, setAuditFrom] = useState("");
  const [auditTo, setAuditTo] = useState("");

  useEffect(() => { setTab(initialTab); }, [initialTab]);

  useEffect(() => {
    let alive = true;
    let unsubscribers = [];
    async function start() {
      if (!user) {
        if (alive) { setChecking(false); setAuthorized(false); }
        return;
      }
      try {
        const memberRef = doc(db, ...ROOT, "members", user.uid);
        const snap = await getDoc(memberRef);
        const member = snap.exists() ? snap.data() : null;
        if (!alive) return;
        if (!member || member.active !== true || member.role !== "owner") {
          setAuthorized(false);
          setChecking(false);
          return;
        }
        setAuthorized(true);
        unsubscribers.push(onSnapshot(collection(db, ...ROOT, "members"), s =>
          setMembers(s.docs.map(d => ({ id: d.id, ...d.data() }))),
          e => setMessage("Staff directory could not be loaded: " + e.message)
        ));
        unsubscribers.push(onSnapshot(
          query(collection(db, ...ROOT, "auditLogs"), orderBy("createdAt", "desc"), limit(100)),
          s => setLogs(s.docs.map(d => ({ id: d.id, ...d.data() }))),
          e => setMessage("Audit log could not be loaded: " + e.message)
        ));
        unsubscribers.push(onSnapshot(doc(db, ...ROOT, "settings", "profile"), s =>
          setProfile(s.exists() ? s.data() : {}),
          e => setMessage("Store settings could not be loaded: " + e.message)
        ));
      } catch (e) {
        if (alive) setMessage(e.message);
      } finally {
        if (alive) setChecking(false);
      }
    }
    start();
    return () => {
      alive = false;
      unsubscribers.forEach(fn => fn());
    };
  }, [user]);

  async function writeAudit(action, entityType, entityId, summary, extra = {}) {
    await setDoc(doc(collection(db, ...ROOT, "auditLogs")), buildAuditRecord({
      action, entityType, entityId, summary, ...extra,
      sourceModule: "administration",
      actorUid: user.uid,
      actorEmail: user.email || "",
      createdAt: serverTimestamp()
    }));
  }

  function updateMember(id, patch) {
    setMembers(prev => prev.map(m => m.id === id ? { ...m, ...patch } : m));
  }

  function applyRole(id, role) {
    updateMember(id, {
      role,
      permissions: makePermissions(role),
      actionPermissions: makeActionPermissions(role)
    });
  }

  async function saveMember(member) {
    setSaving(true);
    setMessage("");
    try {
      await setDoc(doc(db, ...ROOT, "members", member.id), {
        role: member.role || "staff",
        permissions: member.permissions || makePermissions(member.role),
        actionPermissions: member.actionPermissions || makeActionPermissions(member.role),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid
      }, { merge: true });
      await writeAudit("role_permissions_updated", "member", member.id,
        "Updated role and permission profile for " + (member.name || member.email || member.id));
      setMessage("Permissions saved for " + (member.name || member.email || member.id) + ".");
    } catch (e) {
      setMessage("Could not save permissions: " + e.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveSettings(e) {
    e.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const taxRate = Number(profile.taxRate || 0);
      const serviceCharge = Number(profile.serviceCharge || 0);
      if (taxRate < 0 || taxRate > 100 || serviceCharge < 0 || serviceCharge > 100) {
        throw new Error("Tax and service charge rates must be between 0 and 100.");
      }
      const next = {
        ...profile,
        taxRate, serviceCharge,
        updatedAt: serverTimestamp(),
        updatedBy: user.uid
      };
      await setDoc(doc(db, ...ROOT, "settings", "profile"), next, { merge: true });
      await writeAudit("store_settings_updated", "settings", "profile", "Updated business and device configuration");
      setMessage("Settings saved. POS tax calculations and hardware integrations must be connected separately.");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function exportData() {
    setSaving(true);
    setMessage("");
    try {
      const rows = [["collection", "document_id", "data"]];
      for (const [label, path] of paths) {
        const snap = await getDocs(collection(db, ...path.split("/")));
        snap.forEach(d => rows.push([label, d.id, d.data()]));
      }
      const inventory = await getDocs(collection(db, ...ROOT, "inventory"));
      for (const item of inventory.docs) {
        const movementSnap = await getDocs(collection(db, ...ROOT, "inventory", item.id, "movements"));
        movementSnap.forEach(d => rows.push(["inventory_movements:" + item.id, d.id, d.data()]));
      }
      downloadCSV("burgr-labb-data-export-" + new Date().toISOString().slice(0,10) + ".csv", rows);
      await writeAudit("data_exported", "data", "store", "Owner exported available store records");
      setMessage("CSV export prepared. This is a manual export, not an automated backup.");
    } catch (e) {
      setMessage("Export failed: " + e.message);
    } finally {
      setSaving(false);
    }
  }

  const filteredLogs = useMemo(() => logs.filter(log => {
    const text = [log.action, log.entityType, log.entityId, log.summary, log.actorEmail, log.actorUid]
      .join(" ").toLowerCase();
    const matchesText = text.includes(auditSearch.trim().toLowerCase());
    const matchesType = auditType === "all" || log.entityType === auditType;
    const rawDate = log.createdAt?.toDate ? log.createdAt.toDate() : new Date(log.createdAt || 0);
    const day = Number.isNaN(rawDate.getTime()) ? "" : rawDate.toISOString().slice(0, 10);
    const matchesFrom = !auditFrom || (day && day >= auditFrom);
    const matchesTo = !auditTo || (day && day <= auditTo);
    return matchesText && matchesType && matchesFrom && matchesTo;
  }), [logs, auditSearch, auditType, auditFrom, auditTo]);

  function exportAuditCSV() {
    const rows = [["event_id", "timestamp", "actor_email", "actor_uid", "action", "entity_type", "entity_id", "summary", "details"]];
    filteredLogs.forEach(log => rows.push([
      log.id, dateLabel(log.createdAt), log.actorEmail || "", log.actorUid || "",
      log.action || "", log.entityType || "", log.entityId || "", log.summary || "",
      JSON.stringify(log.details || log.changes || {})
    ]));
    downloadCSV("burgr-labb-audit-log-" + new Date().toISOString().slice(0, 10) + ".csv", rows);
    writeAudit("audit_log_exported", "audit_log", "filtered", "Owner exported " + filteredLogs.length + " filtered audit events")
      .catch(e => setMessage("Audit export was downloaded, but the export event could not be recorded: " + e.message));
    setMessage("Exported " + filteredLogs.length + " audit events to CSV.");
  }

  function printAudit() {
    const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
    const rows = filteredLogs.map(log => "<tr><td>" + escapeHTML(dateLabel(log.createdAt)) +
      "</td><td>" + escapeHTML(log.actorEmail || log.actorUid || "Unknown") +
      "</td><td>" + escapeHTML(log.action || "event") +
      "</td><td>" + escapeHTML(log.entityType || "") + " / " + escapeHTML(log.entityId || "") +
      "</td><td>" + escapeHTML(log.summary || "") + "</td></tr>").join("");
    const win = window.open("", "_blank");
    if (!win) { setMessage("Allow pop-ups to print the audit log."); return; }
    win.document.write("<!doctype html><html><head><title>BURGR LABB Audit Log</title><style>" +
      "body{font:12px Arial,sans-serif;padding:24px;color:#222}h1{font-size:20px}" +
      "table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:7px;text-align:left;vertical-align:top}" +
      "th{background:#eee} @media print{button{display:none}}</style></head><body>" +
      "<h1>BURGR LABB — Audit Log</h1><p>Generated " + escapeHTML(new Date().toLocaleString()) +
      " · " + filteredLogs.length + " events</p><table><thead><tr><th>Timestamp</th><th>Actor</th>" +
      "<th>Action</th><th>Entity</th><th>Summary</th></tr></thead><tbody>" + rows +
      "</tbody></table><script>window.onload=()=>window.print()<\/script></body></html>");
    win.document.close();
    writeAudit("audit_log_printed", "audit_log", "filtered", "Owner printed " + filteredLogs.length + " filtered audit events")
      .catch(e => setMessage("Print opened, but the print event could not be recorded: " + e.message));
  }

  function field(key, label, type = "text") {
    return <label className="as-field" key={key}>
      <span>{label}</span>
      <input type={type} value={profile[key] ?? ""} onChange={e =>
        setProfile(p => ({ ...p, [key]: e.target.value }))} />
    </label>;
  }

  if (checking) return <div className="as-workspace">Checking administrator access…</div>;
  if (!authorized) return <div className="as-workspace"><h2>Owner access required</h2><p>Only the active store owner can access Administration & Security.</p></div>;

  const titles = {
    roles: ["Roles & Permissions", "Manage staff roles and access policies."],
    audit: ["Audit Log", "Review the latest recorded administrative and system events."],
    settings: ["Settings & Hardware", "Manage business profile, tax settings and device configuration."],
    data: ["Data Management", "Export available store records and review data protection capabilities."]
  };
  const [heading, subtitle] = titles[tab] || titles.roles;

  return <div className="as-workspace as-admin">
    <header className="as-heading">
      <div><h2>{heading}</h2><p>{subtitle}</p></div>
      <span className="as-live"><ShieldCheck size={16}/> Owner access</span>
    </header>

    {message && <div className="as-alert">{message}</div>}

    {tab === "roles" && <>
      <section className="as-panel">
        <h3><Users size={18}/> Role templates</h3>
        <p className="as-note">Choose a starting template for each employee. The existing module-level View/Edit permissions remain the permissions enforced by current Firestore rules.</p>
        <div className="as-template-grid">
          {Object.entries(roleTemplates).map(([key, value]) =>
            <div className="as-template" key={key}><strong>{value.label}</strong>
              <small>{value.permissions.length} accessible modules</small></div>
          )}
        </div>
      </section>
      <section className="as-panel">
        <h3>Employee access</h3>
        {members.filter(m => m.id !== user.uid).map(member => {
          const role = member.role || "staff";
          const permissions = member.permissions || makePermissions(role);
          const actions = member.actionPermissions || makeActionPermissions(role);
          return <div className="as-member as-admin-member" key={member.id}>
            <div className="as-member-top">
              <div><strong>{member.name || member.displayName || member.email || member.id}</strong>
                <small>{member.email || member.id} · {member.active ? "Active" : "Inactive"}</small></div>
              <select value={role} onChange={e => applyRole(member.id, e.target.value)}>
                {Object.entries(roleTemplates).map(([key, value]) =>
                  <option value={key} key={key}>{value.label}</option>)}
                <option value="owner">Owner</option>
              </select>
            </div>
            {role === "owner" ? <p className="as-note">Owner permissions are controlled by the owner role.</p> : <>
              <div className="as-permissions as-permissions-wide">
                {MODULES.map(mod => <div className="as-permission" key={mod}>
                  <strong>{mod}</strong>
                  <label><input type="checkbox" checked={!!permissions[mod]?.read}
                    onChange={e => updateMember(member.id, { permissions: {
                      ...permissions, [mod]: { ...(permissions[mod] || {}), read: e.target.checked }
                    }})}/> View</label>
                  <label><input type="checkbox" checked={!!permissions[mod]?.write}
                    onChange={e => updateMember(member.id, { permissions: {
                      ...permissions, [mod]: { ...(permissions[mod] || {}), write: e.target.checked }
                    }})}/> Edit</label>
                </div>)}
              </div>
              <details className="as-action-details">
                <summary>Detailed action policy (View / Create / Edit / Delete / Approve / Export)</summary>
                <p className="as-note">Saved as a policy profile. Individual modules must be integrated before these extra actions are enforced.</p>
                <div className="as-action-table">
                  {MODULES.map(mod => <div className="as-action-row" key={mod}>
                    <strong>{mod}</strong>
                    {ACTIONS.map(action => <label key={action}>
                      <input type="checkbox" checked={!!actions[mod]?.[action]}
                        onChange={e => updateMember(member.id, { actionPermissions: {
                          ...actions, [mod]: { ...(actions[mod] || {}), [action]: e.target.checked }
                        }})}/>
                      {action}
                    </label>)}
                  </div>)}
                </div>
              </details>
              <button className="as-primary" disabled={saving} onClick={() => saveMember(member)}>
                <Save size={15}/> Save permissions
              </button>
            </>}
          </div>;
        })}
        {!members.some(m => m.id !== user.uid) && <p>No other employee accounts found.</p>}
      </section>
      <section className="as-panel">
        <h3><Lock size={18}/> Security controls</h3>
        <div className="as-status-grid">
          <div><strong>Owner-only administration</strong><span>Active</span></div>
          <div><strong>Immutable audit entries</strong><span>Firestore rules prevent edits and deletes</span></div>
          <div><strong>PIN overrides / RFID</strong><span>Requires POS and authentication integration</span></div>
          <div><strong>Idle lock / device restrictions</strong><span>Configuration and client enforcement not yet connected</span></div>
        </div>
      </section>
    </>}

    {tab === "audit" && <section className="as-panel">
      <div className="as-audit-tools">
        <label className="as-search"><Search size={16}/><input value={auditSearch}
          onChange={e => setAuditSearch(e.target.value)} placeholder="Search action, employee or event…"/></label>
        <select value={auditType} onChange={e => setAuditType(e.target.value)}>
          <option value="all">All event types</option>
          {["member","settings","data","sale","inventory","finance","workforce","purchase_order","audit_log"].map(t =>
            <option value={t} key={t}>{t.replaceAll("_", " ")}</option>)}
        </select>
        <label className="as-field"><span>From</span><input type="date" value={auditFrom}
          onChange={e => setAuditFrom(e.target.value)}/></label>
        <label className="as-field"><span>To</span><input type="date" value={auditTo}
          onChange={e => setAuditTo(e.target.value)}/></label>
        <button className="as-secondary" type="button" onClick={() => {
          setAuditSearch(""); setAuditType("all"); setAuditFrom(""); setAuditTo("");
        }}>Clear filters</button>
        <button className="as-primary" type="button" onClick={exportAuditCSV}><FileDown size={15}/> Export filtered CSV</button>
        <button className="as-secondary" type="button" onClick={printAudit}>Print / Save PDF</button>
      </div>
      <p className="as-note">Showing {filteredLogs.length} of the latest 100 recorded events. Use Print / Save PDF and choose “Save as PDF” in the print dialog. Records are append-only; coverage depends on each business module emitting its event.</p>
      <div className="as-log-list">
        {filteredLogs.map(log => <article className="as-log" key={log.id}>
          <div><strong>{String(log.action || "event").replaceAll("_", " ")}</strong>
            <small>{log.entityType || "event"} · {log.entityId || "—"}</small></div>
          <p>{log.summary || "No event summary supplied."}</p>
          <small>{log.actorEmail || log.actorUid || "Unknown actor"} · {dateLabel(log.createdAt)}</small>
        </article>)}
        {!filteredLogs.length && <p>No matching audit events.</p>}
      </div>
    </section>}

    {tab === "settings" && <form className="as-panel" onSubmit={saveSettings}>
      <h3><Settings size={18}/> Business profile</h3>
      <div className="as-form-grid">
        {field("storeName", "Business name")}
        {field("branchName", "Branch name")}
        {field("phone", "Business phone")}
        {field("email", "Business email", "email")}
        {field("address", "Business address")}
        {field("currency", "Currency (e.g. PHP)")}
      </div>
      <h3>Tax & service settings</h3>
      <div className="as-form-grid">
        {field("taxRate", "Tax rate (%)", "number")}
        {field("serviceCharge", "Service charge (%)", "number")}
        <label className="as-field"><span>Tax mode</span><select value={profile.taxMode || "vat"} onChange={e => setProfile(p => ({...p, taxMode:e.target.value}))}>
          <option value="vat">VAT</option><option value="non_vat">Non-VAT</option><option value="none">No tax configured</option>
        </select></label>
        <label className="as-field"><span>Menu prices</span><select value={profile.vatPricing || "inclusive"} onChange={e => setProfile(p => ({...p, vatPricing:e.target.value}))}>
          <option value="inclusive">Tax inclusive</option><option value="exclusive">Tax exclusive</option>
        </select></label>
        {field("receiptPrefix", "Receipt prefix")}
        {field("receiptFooter", "Receipt footer")}
      </div>
      <h3>Access policy configuration</h3>
      <div className="as-form-grid">
        {field("idleTimeoutSeconds", "Idle timeout (seconds)", "number")}
        <label className="as-field"><span>Roles allowed to view costs</span>
          <input value={(profile.costVisibilityRoles || ["owner","manager","accountant"]).join(", ")}
            onChange={e => setProfile(p => ({...p, costVisibilityRoles:e.target.value.split(",").map(x=>x.trim()).filter(Boolean)}))}/>
        </label>
      </div>
      <h3><Printer size={18}/> Hardware configuration</h3>
      <div className="as-form-grid">
        {field("receiptPrinterName", "Receipt printer name")}
        {field("kdsDeviceName", "KDS device name")}
        <label className="as-field"><span>Cash drawer connection</span><select value={profile.cashDrawerMode || "not_connected"} onChange={e => setProfile(p => ({...p,cashDrawerMode:e.target.value}))}>
          <option value="not_connected">Not connected</option><option value="printer_kick">Printer kick</option><option value="manual">Manual</option>
        </select></label>
        <label className="as-field"><span>Offline mode</span><select value={profile.offlineMode || "not_configured"} onChange={e => setProfile(p => ({...p,offlineMode:e.target.value}))}>
          <option value="not_configured">Not configured</option><option value="read_only">Read-only fallback preference</option>
        </select></label>
      </div>
      <p className="as-note">These values are saved as configuration only. They do not yet change POS tax calculations, connect printers or drawers, enforce idle locking, or enable offline synchronization.</p>
      <button className="as-primary" disabled={saving} type="submit"><Save size={16}/> Save settings</button>
    </form>}

    {tab === "data" && <>
      <section className="as-panel">
        <h3><Database size={18}/> Manual data export</h3>
        <p>Export available store records to one CSV file, including members, sales, kitchen, inventory, stock movements, purchase orders, workforce records, expenses, cash sessions, audit logs and settings.</p>
        <button className="as-primary" disabled={saving} onClick={exportData}>
          {saving ? <RefreshCw size={16}/> : <FileDown size={16}/>} Export store data to CSV
        </button>
      </section>
      <section className="as-panel">
        <h3>Data protection & controls</h3>
        <div className="as-status-grid">
          <div><strong>Manual CSV export</strong><span>Available</span></div>
          <div><strong>Automated backups / PITR</strong><span>Not configured — requires Firebase / Google Cloud setup</span></div>
          <div><strong>CSV / Excel import with validation</strong><span>Not implemented</span></div>
          <div><strong>Archiving / retention rules</strong><span>Not implemented</span></div>
          <div><strong>Fiscal period lock</strong><span>Not implemented</span></div>
          <div><strong>Training / sandbox mode</strong><span>Not implemented</span></div>
          <div><strong>Multi-branch data separation</strong><span>Current store data uses a single store ID</span></div>
        </div>
      </section>
    </>}
  </div>;
}
