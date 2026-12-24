import React, { useEffect, useMemo, useState } from "react";
import {
  collection, doc, getDoc, getDocs, onSnapshot, orderBy, limit,
  query, serverTimestamp, setDoc
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { recordAuditEvent, AUDIT_RETENTION_NOTE } from "../services/auditLog";
import {
  ShieldCheck, ClipboardList, Settings, FileDown, Save,
  Search, RefreshCw, Lock, Printer, Database, Users
} from "lucide-react";

const STORE = "burgr-labb";
const ROOT = ["stores", STORE];
const MODULES = ["sales", "kitchen", "guests", "inventory", "purchasing", "finance", "workforce"];
const ACTIONS = ["view", "create", "edit", "delete", "approve", "export"];

const roleTemplates = {
  owner: { label: "Owner / Super Admin", legacyRole: "owner", permissions: MODULES, write: MODULES, auditRead: true },
  general_manager: { label: "General Manager / Operations Manager", legacyRole: "manager", permissions: MODULES, write: MODULES, auditRead: false },
  shift_supervisor: { label: "Shift Supervisor / Assistant Manager", legacyRole: "shift_lead", permissions: ["sales","kitchen","guests","inventory","purchasing","workforce","finance"], write: ["sales","kitchen","guests","workforce","finance"], auditRead: false },
  cashier: { label: "Cashier / Front of House", legacyRole: "cashier", permissions: ["sales","guests","kitchen"], write: ["sales","guests","kitchen"], auditRead: false },
  kitchen: { label: "Kitchen / Line Cook", legacyRole: "kitchen", permissions: ["kitchen","inventory"], write: ["kitchen"], auditRead: false },
  inventory_clerk: { label: "Inventory / Purchasing Clerk", legacyRole: "staff", permissions: ["inventory","purchasing"], write: ["inventory","purchasing"], auditRead: false },
  accountant: { label: "Accountant / Bookkeeper (Read Only)", legacyRole: "accountant", permissions: ["finance","sales","purchasing","inventory","workforce"], write: [], auditRead: false },
  staff: { label: "Staff (Restricted)", legacyRole: "staff", permissions: ["sales","kitchen"], write: [], auditRead: false }
};

const ACTION_CODES = [
  "pos.void_before_fire","pos.void_after_fire","pos.refund_completed_sale","pos.reprint_receipt",
  "cash.open_no_sale_drawer","cash.record_payout","cash.blind_count_close","cash.run_z_reading",
  "catalog.toggle_86_out_of_stock","catalog.edit_price","catalog.edit_bom_recipe",
  "promo.apply_manual_discount","loyalty.adjust_points_balance","customer.raise_house_account_limit",
  "customer.override_credit_hold","inventory.submit_blind_count","inventory.view_variance_and_approve",
  "po.create_draft","po.approve_over_threshold","supplier.edit_bank_payout_details",
  "hr.view_pay_rates","hr.approve_timesheet_edits","hr.run_payroll",
  "accounting.view_net_profit","accounting.export_bir_reports","accounting.lock_period"
];

const ROLE_ACTION_DEFAULTS = {
  owner: ACTION_CODES,
  general_manager: ACTION_CODES.filter(x => !["supplier.edit_bank_payout_details","hr.run_payroll","accounting.lock_period"].includes(x)),
  shift_supervisor: ["pos.void_before_fire","pos.void_after_fire","pos.refund_completed_sale","pos.reprint_receipt","cash.open_no_sale_drawer","cash.record_payout","cash.blind_count_close","cash.run_z_reading","catalog.toggle_86_out_of_stock","promo.apply_manual_discount","inventory.submit_blind_count","inventory.view_variance_and_approve","hr.approve_timesheet_edits"],
  cashier: ["pos.void_before_fire","pos.reprint_receipt","promo.apply_manual_discount"],
  kitchen: ["catalog.toggle_86_out_of_stock","inventory.submit_blind_count"],
  inventory_clerk: ["po.create_draft","inventory.submit_blind_count"],
  accountant: ["accounting.export_bir_reports"]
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
      delete: false, approve: false, export: role === "general_manager" || role === "accountant"
    };
  });
  ACTION_CODES.forEach(code => { p[code] = ROLE_ACTION_DEFAULTS[role]?.includes(code) || false; });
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
  const [auditSeverity, setAuditSeverity] = useState("all");
  const [auditAction, setAuditAction] = useState("all");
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
          setMembers(s.docs.map(d => ({ id: d.id, ...d.data() })))
        ));
        unsubscribers.push(onSnapshot(
          query(collection(db, ...ROOT, "auditLogs"), orderBy("createdAt", "desc"), limit(100)),
          s => setLogs(s.docs.map(d => ({ id: d.id, ...d.data() }))),
          e => setMessage("Audit log could not be loaded: " + e.message)
        ));
        unsubscribers.push(onSnapshot(doc(db, ...ROOT, "settings", "profile"), s =>
          setProfile(s.exists() ? s.data() : {})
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
    return recordAuditEvent(db, {
      module: extra.module || (entityType === "member" ? "SECURITY" : String(entityType || "SYSTEM").toUpperCase()),
      actionCode: action.includes(".") ? action : "admin." + action,
      targetRecordId: entityId, entityType, summary,
      severity: extra.severity || "INFO",
      oldValue: extra.oldValue, newValue: extra.newValue,
      reasonCode: extra.reasonCode, freeTextNote: extra.freeTextNote,
      metadata: extra
    });
  }

  function updateMember(id, patch) {
    setMembers(prev => prev.map(m => m.id === id ? { ...m, ...patch } : m));
  }

  function applyRole(id, role) {
    applyRoles(id, [role]);
  }

  function applyRoles(id, roles) {
    const selected = roles.length ? roles : ["staff"];
    const combinedPermissions = {};
    const combinedActions = {};
    MODULES.forEach(module => {
      combinedPermissions[module] = { read: false, write: false };
    });
    combinedPermissions.admin = { auditRead: false };
    selected.forEach(role => {
      const permissions = makePermissions(role);
      MODULES.forEach(module => {
        combinedPermissions[module].read ||= !!permissions[module]?.read;
        combinedPermissions[module].write ||= !!permissions[module]?.write;
      });
      combinedPermissions.admin.auditRead ||= !!permissions.admin?.auditRead;
      Object.assign(combinedActions, makeActionPermissions(role));
    });
    updateMember(id, {
      role: roleTemplates[selected[0]]?.legacyRole || "staff",
      roleAssignments: selected,
      permissions: combinedPermissions,
      actionPermissions: combinedActions
    });
  }

  async function saveMember(member) {
    setSaving(true);
    setMessage("");
    try {
      await setDoc(doc(db, ...ROOT, "members", member.id), {
        role: member.role || "staff",
        roleAssignments: member.roleAssignments || [member.role || "staff"],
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
    const text = [log.actionCode, log.action, log.entityType, log.entityId, log.targetRecordId,
      log.summary, log.actorEmail, log.actorUid, log.terminalId, log.reasonCode]
      .join(" ").toLowerCase();
    const d = log.createdAt?.toDate ? log.createdAt.toDate() : new Date(log.clientTimestamp || 0);
    const day = Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0,10);
    return text.includes(auditSearch.toLowerCase())
      && (auditType === "all" || log.entityType === auditType || log.module === auditType)
      && (auditSeverity === "all" || log.severity === auditSeverity)
      && (auditAction === "all" || String(log.actionCode || "").includes(auditAction))
      && (!auditFrom || day >= auditFrom) && (!auditTo || day <= auditTo);
  }), [logs, auditSearch, auditType, auditSeverity, auditAction, auditFrom, auditTo]);

  function exportAuditCSV() {
    const rows = [["server_timestamp","business_date","actor_user_id","actor_role_at_time","approver_manager_id","branch_id","terminal_id","module","action_code","severity","target_record_id","old_value","new_value","reason_code","free_text_note"]];
    filteredLogs.forEach(log => rows.push([
      log.createdAt?.toDate ? log.createdAt.toDate().toISOString() : "",
      log.businessDate || "", log.actorUid || "", log.actorRoleAtTime || "",
      log.approverManagerId || "", log.branchId || "", log.terminalId || "",
      log.module || "", log.actionCode || log.action || "", log.severity || "",
      log.targetRecordId || log.entityId || "", log.oldValue, log.newValue,
      log.reasonCode || "", log.freeTextNote || log.summary || ""
    ]));
    downloadCSV("burgr-labb-audit-" + new Date().toISOString().replace(/[:.]/g,"-") + ".csv", rows);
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
        <p className="as-note">Role templates can be combined per employee. The module permissions remain active for existing workflows; the named action policies are saved for staged enforcement as each workflow is connected.</p>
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
              <label className="as-field"><span>Additional roles (multi-role assignment)</span><select multiple value={(member.roleAssignments || [role]).filter(x => x !== "owner")} onChange={e => applyRoles(member.id, Array.from(e.target.selectedOptions).map(o => o.value))}>{Object.entries(roleTemplates).filter(([key]) => key !== "owner").map(([key,value]) => <option value={key} key={key}>{value.label}</option>)}</select><small>Use Ctrl/Command or touch multi-select to assign more than one role.</small></label>\n              <div className="as-permissions as-permissions-wide">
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
          onChange={e => setAuditSearch(e.target.value)} placeholder="Search employee, terminal, order or receipt…"/></label>
        <select value={auditSeverity} onChange={e => setAuditSeverity(e.target.value)}>
          <option value="all">All severity</option><option value="CRITICAL">Critical only</option><option value="WARNING">Warning</option><option value="INFO">Info</option>
        </select>
        <select value={auditAction} onChange={e => setAuditAction(e.target.value)}>
          <option value="all">All actions</option><option value="void">Voids</option><option value="refund">Refunds</option><option value="no_sale">No-sale opens</option><option value="price">Price edits</option><option value="stock">Stock changes</option>
        </select>
        <label className="as-field"><span>From</span><input type="date" value={auditFrom} onChange={e=>setAuditFrom(e.target.value)}/></label>
        <label className="as-field"><span>To</span><input type="date" value={auditTo} onChange={e=>setAuditTo(e.target.value)}/></label>
        <select value={auditType} onChange={e => setAuditType(e.target.value)}>
          <option value="all">All modules</option>
          {["POS","CASH","INVENTORY","CATALOG","HR","FINANCE","SECURITY","sale","inventory","finance","workforce","member","settings"].map(t =>
            <option value={t} key={t}>{t}</option>)}
        </select>
        <button className="as-primary" onClick={exportAuditCSV}><FileDown size={15}/> Export filtered CSV</button>
      </div>
      <p className="as-note">Showing the latest 100 events. Audit entries are append-only under Firestore client rules. {AUDIT_RETENTION_NOTE}</p>
      <div className="as-log-list">
        {filteredLogs.map(log => <article className="as-log" key={log.id}>
          <div><strong>{String(log.actionCode || log.action || "event").replaceAll("_", " ")}</strong>
            <small>{log.module || log.entityType || "event"} · {log.targetRecordId || log.entityId || "—"} · {log.severity || "INFO"}</small></div>
          <p>{log.summary || "No event summary supplied."}</p>
          <small>{log.actorEmail || log.actorUid || "Unknown actor"} ({log.actorRoleAtTime || "role unavailable"}) · {log.terminalId || "terminal unknown"} · {dateLabel(log.createdAt)}</small>
          {(log.reasonCode || log.freeTextNote) && <small>Reason: {log.reasonCode || "—"} {log.freeTextNote || ""}</small>}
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
