import React, { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, getDoc, limit, onSnapshot, orderBy, query, serverTimestamp } from "firebase/firestore";
import { auth, db } from "../firebase";
import { STORE_ID, STORE_ROOT } from "../config/store";
import { buildAuditRecord } from "../services/auditRecords.js";
import "./audit-forensics.css";
import {
  Activity, AlertTriangle, ArrowUpRight, CalendarDays, CheckCircle2, ClipboardCopy,
  Clock3, Download, FileJson, FileText, Fingerprint, Flag, Hash, History, Link2,
  LockKeyhole, Search, ShieldAlert, ShieldCheck, SlidersHorizontal, Terminal,
  UserRound, X
} from "lucide-react";

const STORE = STORE_ID;
const ROOT = STORE_ROOT;
const CATEGORIES = [
  ["all", "All Events"],
  ["sales", "Sales, Voids & Refunds"],
  ["inventory", "Inventory, BOM & Waste"],
  ["purchasing", "Purchasing & Payables"],
  ["cash", "Cash & Z-Day Closures"],
  ["tax", "Tax & Statutory Reliefs"],
  ["people", "Staff, PINs & RBAC"],
  ["system", "System & Hardware Sync"]
];
const HIGH_RISK = /void|refund|override|adjust|delete|permission|role_|pin|drawer|cash|stocktake|payroll|tax|export|lock|unlock|approval|reversal/i;
const CATEGORY_MATCH = {
  sales: /sale|order|receipt|void|refund|discount|price|pos|kitchen|kds/i,
  inventory: /inventory|stock|recipe|bom|waste|spoil|movement|count/i,
  purchasing: /purchase|supplier|payable|invoice|goods.?received|grn|po_/i,
  cash: /cash|drawer|payout|shift|z.?day|close|reconcil/i,
  tax: /tax|statutory|bir|accounting|ledger|filing/i,
  people: /member|staff|employee|role|permission|pin|attendance|payroll|workforce/i,
  system: /system|hardware|device|terminal|sync|setting|export|backup|data/i
};
const asDate = value => value?.toDate ? value.toDate() : value ? new Date(value) : null;
const stamp = value => {
  const d = asDate(value);
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : "Timestamp unavailable";
};
const safeText = value => {
  if (value == null || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};
const eventCategory = log => {
  const haystack = [log.action, log.entityType, log.entityId, log.summary, log.module].join(" ").toLowerCase();
  return Object.entries(CATEGORY_MATCH).find(([, re]) => re.test(haystack))?.[0] || "system";
};
const riskOf = log => {
  const explicit = String(log.severity || log.riskTier || log.risk || "").toLowerCase();
  if (explicit.includes("override")) return "Override";
  if (explicit.includes("high")) return "High-Risk";
  if (explicit.includes("warning")) return "Warning";
  if (HIGH_RISK.test([log.action, log.entityType, log.summary].join(" "))) return "High-Risk";
  return "Info";
};
const outcomeOf = log => log.outcome || log.status || (String(log.action || "").includes("blocked") ? "Blocked" : "Recorded");
const csvCell = value => '"' + String(typeof value === "string" ? value : JSON.stringify(value ?? "")).replace(/"/g, '""') + '"';
const downloadBlob = (filename, content, type) => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export default function AuditLogForensics() {
  const user = auth.currentUser;
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [logs, setLogs] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [severity, setSeverity] = useState("all");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [inspectorTab, setInspectorTab] = useState("diff");
  const [utilityOpen, setUtilityOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    let unsubscribe = null;
    async function start() {
      if (!user) { if (alive) { setChecking(false); setAuthorized(false); } return; }
      try {
        const memberSnap = await getDoc(doc(db, ...ROOT, "members", user.uid));
        const member = memberSnap.exists() ? memberSnap.data() : null;
        if (!alive) return;
        if (!member || member.active !== true || member.role !== "owner") {
          setAuthorized(false); setChecking(false); return;
        }
        setAuthorized(true);
        const logsQuery = query(collection(db, ...ROOT, "auditLogs"), orderBy("createdAt", "desc"), limit(500));
        unsubscribe = onSnapshot(logsQuery, snapshot => {
          if (!alive) return;
          const next = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
          setLogs(next);
          setSelectedId(current => current && next.some(x => x.id === current) ? current : next[0]?.id || "");
          setLoadError("");
        }, error => { if (alive) setLoadError("Audit events could not be loaded: " + error.message); });
      } catch (error) {
        if (alive) setLoadError(error.message);
      } finally { if (alive) setChecking(false); }
    }
    start();
    return () => { alive = false; if (unsubscribe) unsubscribe(); };
  }, [user]);

  const filtered = useMemo(() => logs.filter(log => {
    const categoryMatch = category === "all" || eventCategory(log) === category;
    const risk = riskOf(log);
    const severityMatch = severity === "all" || risk.toLowerCase() === severity.toLowerCase();
    const flaggedMatch = !flaggedOnly || risk === "High-Risk" || risk === "Override";
    const d = asDate(log.createdAt);
    const day = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : "";
    const dateMatch = (!from || (day && day >= from)) && (!to || (day && day <= to));
    const searchable = [
      log.id, log.eventId, log.receiptId, log.invoiceNumber, log.poNumber, log.grnNumber,
      log.actorUid, log.actorEmail, log.actorName, log.approverUid, log.approverName,
      log.entityType, log.entityId, log.summary, log.action, log.module, log.stationId,
      log.terminalId, log.deviceId, log.ipAddress, log.branchId
    ].join(" ").toLowerCase();
    return categoryMatch && severityMatch && flaggedMatch && dateMatch && searchable.includes(search.trim().toLowerCase());
  }), [logs, category, severity, flaggedOnly, from, to, search]);

  const selected = filtered.find(x => x.id === selectedId) || filtered[0] || null;
  const highRiskCount = filtered.filter(x => ["High-Risk", "Override"].includes(riskOf(x))).length;
  const formatAction = log => String(log.action || "Event recorded").replace(/[_-]+/g, " ");
  const before = selected?.before || selected?.previous || selected?.changes?.before || selected?.details?.before || null;
  const after = selected?.after || selected?.next || selected?.changes?.after || selected?.details?.after || null;
  const details = selected?.details || selected?.changes || selected?.payload || {};
  const metadata = selected?.metadata || selected?.context || {};

  async function recordExport(count, format) {
    try {
      await addDoc(collection(db, ...ROOT, "auditLogs"), buildAuditRecord({
        action: "audit_log_exported", entityType: "audit_log", entityId: "filtered",
        summary: "Owner exported " + count + " audit events as " + format,
        sourceModule: "administration",
        actorUid: user.uid, actorEmail: user.email || "", createdAt: serverTimestamp(),
        exportFormat: format, exportedEventCount: count
      }));
    } catch (error) {
      setNotice("The export was created, but its export event could not be recorded: " + error.message);
    }
  }
  async function exportCSV() {
    const rows = [["event_id","timestamp","actor","approver","action","entity_type","entity_id","channel","risk","outcome","summary","details"]];
    filtered.forEach(log => rows.push([
      log.id, stamp(log.createdAt), log.actorName || log.actorEmail || log.actorUid || "",
      log.approverName || log.approverUid || "", log.action || "", log.entityType || "",
      log.entityId || "", log.channel || log.stationId || "", riskOf(log), outcomeOf(log),
      log.summary || "", detailsForExport(log)
    ]));
    downloadBlob("burgr-labb-audit-filtered-" + new Date().toISOString().slice(0,10) + ".csv",
      "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
    await recordExport(filtered.length, "CSV");
    setNotice("CSV evidence export created for " + filtered.length + " loaded, filtered events. It is not digitally signed.");
  }
  function detailsForExport(log) { return log.details || log.changes || log.payload || {}; }
  async function exportPack() {
    const pack = {
      title: "BURGR LABB — Audit Evidence Export",
      generatedAt: new Date().toISOString(),
      generatedBy: user.email || user.uid,
      scope: { category, from: from || null, to: to || null, severity, flaggedOnly, search: search || null },
      signatureStatus: "Unsigned — cryptographic signing is not configured",
      source: "Existing Firestore auditLogs records; no source records modified",
      events: filtered.map(log => ({ ...log, createdAt: asDate(log.createdAt)?.toISOString() || null }))
    };
    downloadBlob("burgr-labb-audit-pack-" + new Date().toISOString().slice(0,10) + ".json",
      JSON.stringify(pack, null, 2), "application/json");
    await recordExport(filtered.length, "JSON");
    setNotice("JSON audit pack created for " + filtered.length + " loaded, filtered events. Watermarked as unsigned.");
  }
  function copyReference() {
    if (!selected) return;
    const value = selected.eventId || selected.id;
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => setNotice("Copy is unavailable in this browser."));
    else setNotice("Clipboard access is unavailable in this browser.");
  }
  function clearFilters() {
    setCategory("all"); setSearch(""); setFrom(""); setTo(""); setSeverity("all"); setFlaggedOnly(false);
  }

  if (checking) return <div className="af-workspace"><div className="af-state">Checking owner access…</div></div>;
  if (!authorized) return <div className="af-workspace"><div className="af-state"><ShieldAlert/><h2>Owner access required</h2><p>Only the active store owner can review the audit ledger.</p></div></div>;

  return <div className="af-workspace">
    <header className="af-heading">
      <div><div className="af-eyebrow">GOVERNANCE / IMMUTABLE RECORD REVIEW</div><h1>Audit & Forensics</h1><p>Read-only review of recorded operational and administrative events.</p></div>
      <div className="af-heading-state"><span><span className="af-dot"/> LIVE RECORD FEED</span><small>Owner review scope</small></div>
    </header>

    <section className="af-filter-dock">
      <div className="af-category-tabs" role="tablist" aria-label="Event categories">
        {CATEGORIES.map(([key, label]) => <button key={key} className={category === key ? "active" : ""} onClick={() => setCategory(key)}>{label}</button>)}
      </div>
      <div className="af-filter-row">
        <label className="af-search"><Search size={16}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search event, receipt, PO, employee, actor, device…" /></label>
        <label className="af-filter-field"><CalendarDays size={15}/><input aria-label="From date" type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
        <label className="af-filter-field"><span>TO</span><input aria-label="To date" type="date" value={to} onChange={e => setTo(e.target.value)}/></label>
        <select value={severity} onChange={e => setSeverity(e.target.value)} aria-label="Severity">
          <option value="all">All severity</option><option value="Info">Info</option><option value="Warning">Warning</option><option value="High-Risk">High-Risk</option><option value="Override">Override</option>
        </select>
        <button className={"af-toggle " + (flaggedOnly ? "active" : "")} onClick={() => setFlaggedOnly(v => !v)}><Flag size={14}/> Flagged / High-Risk</button>
        <button className="af-quiet" onClick={clearFilters}>Clear</button>
        <div className="af-utilities">
          <button className="af-quiet" onClick={() => setUtilityOpen(v => !v)}><SlidersHorizontal size={15}/> Saved filters</button>
          <button className="af-quiet" onClick={() => setNotice("Hash-chain verification is unavailable: no persisted hash, sequence, or verification service is configured.")}><Fingerprint size={15}/> Verify chain</button>
          <button className="af-primary" onClick={exportPack}><FileJson size={15}/> Export audit pack</button>
          {utilityOpen && <div className="af-utility-pop"><strong>Saved forensic filters</strong><p>Saved filters are not connected to a shared backend yet. Current filters remain active in this session.</p><button onClick={() => { clearFilters(); setUtilityOpen(false); }}>Reset to all events</button></div>}
        </div>
      </div>
    </section>

    {notice && <div className="af-notice"><span>{notice}</span><button onClick={() => setNotice("")} aria-label="Dismiss"><X size={15}/></button></div>}
    {loadError && <div className="af-notice error"><span>{loadError}</span></div>}

    <section className="af-kpis">
      <article><span><Activity/> Events in loaded window</span><strong>{filtered.length.toLocaleString()}</strong><small>From {logs.length} live-loaded records (maximum 500)</small></article>
      <article><span><ShieldAlert/> High-risk & overrides</span><strong>{highRiskCount.toLocaleString()}</strong><small>Explicit metadata or action-name classification</small></article>
      <article><span><LockKeyhole/> PIN escalations</span><strong>Not tracked</strong><small>Current event schema has no verified PIN escalation field</small></article>
      <article><span><AlertTriangle/> Unreconciled anomalies</span><strong>Not measured</strong><small>Receipt, GRN, Z-day and shift tie-outs are not linked here</small></article>
      <article className="af-integrity-kpi"><span><Fingerprint/> Chain integrity</span><strong>Unverified</strong><small>No hash-chain metadata/service is configured</small></article>
    </section>

    <section className="af-main-grid">
      <div className="af-ledger-panel">
        <div className="af-panel-head"><div><span className="af-eyebrow">APPEND-ONLY SOURCE VIEW</span><h2>Event ledger</h2><p>Rows are selectable; source events cannot be edited or deleted here.</p></div><span className="af-count">{filtered.length} EVENTS</span></div>
        <div className="af-ledger-scroll">
          <table className="af-table"><thead><tr><th>Timestamp / Event ID</th><th>Module / Action</th><th>Actor / Approver</th><th>Target / Channel</th><th>Risk / Outcome</th></tr></thead>
            <tbody>{filtered.map(log => {
              const risk = riskOf(log);
              return <tr key={log.id} className={selected?.id === log.id ? "selected" : ""} onClick={() => { setSelectedId(log.id); setInspectorTab("diff"); }}>
                <td><strong>{stamp(log.createdAt)}</strong><small>{log.eventId || log.id}</small></td>
                <td><strong>{log.module || log.entityType || "System"}</strong><small>{formatAction(log)}</small></td>
                <td><strong>{log.actorName || log.actorEmail || "Actor not recorded"}</strong><small>{log.approverName || log.approverUid ? "Approver: " + (log.approverName || log.approverUid) : "No approver field"}</small></td>
                <td><strong>{log.entityType || "—"} / {log.entityId || "—"}</strong><small>{log.channel || log.stationId || log.terminalId || "Channel not recorded"}</small></td>
                <td><span className={"af-risk " + risk.toLowerCase().replace(/[^a-z]+/g,"-")}>{risk}</span><small>{outcomeOf(log)}</small></td>
              </tr>;
            })}</tbody>
          </table>
          {!filtered.length && <div className="af-empty"><History size={22}/><strong>No matching audit events</strong><span>Try clearing the filters. No sample events are displayed.</span></div>}
        </div>
        <div className="af-ledger-foot"><span>Live query · newest 500 records · read-only</span><button onClick={() => { clearFilters(); setSelectedId(logs[0]?.id || ""); }}>Reset ledger view</button></div>
      </div>

      <aside className="af-inspector">
        <div className="af-inspector-head"><div><span className="af-eyebrow">SELECTED RECORD</span><h2>Event inspector</h2></div><span className="af-readonly"><LockKeyhole size={13}/> READ ONLY</span></div>
        {selected ? <>
          <div className="af-event-id"><div><span>EVENT REFERENCE</span><strong>{selected.eventId || selected.id}</strong></div><button onClick={copyReference}><ClipboardCopy size={15}/>{copied ? "Copied" : "Copy ref"}</button></div>
          <div className="af-event-summary"><span className={"af-risk " + riskOf(selected).toLowerCase().replace(/[^a-z]+/g,"-")}>{riskOf(selected)}</span><h3>{formatAction(selected)}</h3><p>{selected.summary || "No event summary was recorded."}</p><small>{stamp(selected.createdAt)} · {selected.entityType || "Unspecified entity"}</small></div>
          <div className="af-inspector-tabs">
            {[["diff","Before / After"],["context","Context"],["chain","Correlated chain"],["integrity","Integrity"]].map(([key,label]) => <button key={key} className={inspectorTab === key ? "active" : ""} onClick={() => setInspectorTab(key)}>{label}</button>)}
          </div>
          <div className="af-inspector-body">
            {inspectorTab === "diff" && <div className="af-detail-stack">
              {before || after ? <div className="af-diff-grid"><div><span>BEFORE</span><pre>{JSON.stringify(before || {}, null, 2)}</pre></div><div><span>AFTER</span><pre>{JSON.stringify(after || {}, null, 2)}</pre></div></div> : <div className="af-unavailable"><FileText/><strong>No before/after snapshot</strong><p>This event contains no structured prior and updated values. The recorded payload is shown below.</p></div>}
              <div className="af-detail-block"><span>RECORDED PAYLOAD</span><pre>{JSON.stringify(details, null, 2)}</pre></div>
              <div className="af-detail-block"><span>REASON / SUMMARY</span><p>{selected.reason || selected.summary || "No reason code recorded."}</p></div>
            </div>}
            {inspectorTab === "context" && <div className="af-detail-stack">
              <InfoRow label="Actor" value={selected.actorName || selected.actorEmail || selected.actorUid}/>
              <InfoRow label="Approver" value={selected.approverName || selected.approverUid}/>
              <InfoRow label="Branch" value={selected.branchId}/>
              <InfoRow label="Terminal / Device" value={selected.terminalId || selected.deviceId}/>
              <InfoRow label="Station / Channel" value={selected.stationId || selected.channel}/>
              <InfoRow label="Session" value={selected.sessionId}/>
              <InfoRow label="App / Build" value={selected.appVersion || selected.buildVersion}/>
              <InfoRow label="IP address" value={selected.ipAddress}/>
              <InfoRow label="Sync state" value={selected.syncStatus || selected.offlineSyncStatus}/>
              <div className="af-detail-block"><span>CONTEXT METADATA</span><pre>{JSON.stringify(metadata, null, 2)}</pre></div>
              <p className="af-subtle">Raw PINs are never displayed. No PIN verification record is currently present in the source event schema.</p>
            </div>}
            {inspectorTab === "chain" && <div className="af-unavailable"><Link2/><strong>No correlated event chain</strong><p>Linked event IDs and upstream/downstream references are not stored consistently in the current audit records.</p><small>Source event: {selected.id}</small></div>}
            {inspectorTab === "integrity" && <div className="af-detail-stack">
              <InfoRow label="Sequence number" value={selected.sequenceNumber}/>
              <InfoRow label="Checksum / hash" value={selected.hash || selected.checksum}/>
              <InfoRow label="Previous hash" value={selected.previousHash}/>
              <InfoRow label="Retention class" value={selected.retentionClass}/>
              <InfoRow label="Reviewer notes" value={selected.reviewerNotes}/>
              <div className="af-unavailable compact"><Fingerprint/><strong>Integrity attestation unavailable</strong><p>Existing records are read-only in this screen, but cryptographic append-only verification and retention locks are not configured.</p></div>
            </div>}
          </div>
          <div className="af-source-link"><span>Source record</span><strong>{selected.entityType || "Audit event"} · {selected.entityId || selected.id}</strong><small>Deep-link navigation to the source module is not configured.</small></div>
        </> : <div className="af-empty"><History/><strong>Select an event</strong><span>Choose a row to inspect its recorded fields.</span></div>}
      </aside>
    </section>

    <footer className="af-bottom-dock">
      <div className="af-dock-item"><ShieldCheck/><span><strong>Retention policy</strong><small>Not configured in current backend</small></span></div>
      <div className="af-dock-item"><Flag/><span><strong>High-risk queue</strong><small>{highRiskCount} flagged by available event fields</small></span></div>
      <div className="af-dock-actions"><button onClick={exportCSV}><Download size={15}/> Export filtered log</button><button onClick={exportPack}><FileJson size={15}/> Compliance snapshot</button></div>
      <div className="af-dock-meta"><span><strong>{logs.length}</strong> loaded</span><span><strong>Not reported</strong> offline queue</span><span><strong>Not available</strong> last verification</span></div>
    </footer>
  </div>;
}

function InfoRow({ label, value }) {
  return <div className="af-info-row"><span>{label}</span><strong>{safeText(value)}</strong></div>;
}
