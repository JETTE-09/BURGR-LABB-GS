import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import worker, {
  oneSignalIdempotencyKey, retryPending, sendPush, subscribePage
} from "../workers/customer-push/src/index.js";

class FakeStatement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() {
    const [a] = this.values;
    if (this.sql.includes("SELECT consent_status FROM customer_consents")) {
      const value = this.db.consents.get(a);
      return value ? { consent_status: value.consent_status } : null;
    }
    if (this.sql.includes("SELECT * FROM pairing_tokens")) {
      const row = this.db.pairings.get(a);
      if (!row) return null;
      if (this.sql.includes("expires_at>?") &&
          !(row.expires_at > this.values[1] && row.claimed_at == null)) return null;
      if (this.sql.includes("claimed_at IS NULL") && row.claimed_at != null) return null;
      return { ...row };
    }
    if (this.sql.includes("SELECT * FROM push_outbox WHERE event_id")) {
      const row = this.db.outbox.get(a);
      return row ? { ...row } : null;
    }
    throw new Error("Unexpected first() SQL: " + this.sql);
  }
  async all() {
    if (this.sql.includes("SELECT * FROM push_outbox WHERE status='pending'")) {
      const maxAttempts = this.values[0];
      return { results: [...this.db.outbox.values()]
        .filter(row => row.status === "pending" && row.attempts < maxAttempts)
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, 50).map(row => ({ ...row })) };
    }
    throw new Error("Unexpected all() SQL: " + this.sql);
  }
  async run() {
    const v = this.values;
    if (this.sql.includes("INSERT OR IGNORE INTO push_outbox")) {
      const [event_id, guest_external_id, event_type, title, body, created_at] = v;
      if (!this.db.outbox.has(event_id)) this.db.outbox.set(event_id, {
        event_id, guest_external_id, event_type, title, body,
        status: "pending", attempts: 0, created_at, sent_at: null, last_error: null
      });
      return { meta: { changes: 1 } };
    }
    if (this.sql.includes("UPDATE push_outbox SET status='skipped' WHERE event_id")) {
      const row = this.db.outbox.get(v[0]);
      if (row?.status === "pending") { row.status = "skipped"; return { meta: { changes: 1 } }; }
      return { meta: { changes: 0 } };
    }
    if (this.sql.includes("UPDATE push_outbox SET status='sent'")) {
      const [sent_at, event_id] = v;
      const row = this.db.outbox.get(event_id);
      if (row?.status === "pending") {
        row.status = "sent"; row.sent_at = sent_at; row.attempts += 1; row.last_error = null;
        return { meta: { changes: 1 } };
      }
      return { meta: { changes: 0 } };
    }
    if (this.sql.includes("UPDATE push_outbox SET attempts=attempts+1,last_error=?")) {
      const [last_error, event_id] = v;
      const row = this.db.outbox.get(event_id);
      if (row) { row.attempts += 1; row.last_error = last_error; }
      return { meta: { changes: row ? 1 : 0 } };
    }
    if (this.sql.includes("UPDATE push_outbox SET status='skipped',last_error=")) {
      const [guest_external_id] = v;
      let changes = 0;
      for (const row of this.db.outbox.values()) {
        if (row.guest_external_id === guest_external_id && row.status === "pending") {
          row.status = "skipped";
          row.last_error = "Consent revoked before delivery";
          changes++;
        }
      }
      return { meta: { changes } };
    }
    if (this.sql.includes("INSERT INTO customer_consents")) {
      const [guest_external_id, status, consented_at, customer_origin, verified_at, updated_at] = v;
      const [revokedGuest, revokedAt, revokedOrigin, revokedUpdatedAt] = v;
      if (this.sql.includes("VALUES(?,'revoked'")) {
        const id = revokedGuest;
        this.db.consents.set(id, { consent_status: "revoked", revoked_at: revokedAt, customer_origin: revokedOrigin, updated_at: revokedUpdatedAt });
      } else {
        this.db.consents.set(guest_external_id, { consent_status: status || "opted_in", consented_at, customer_origin, onesignal_verified_at: verified_at, updated_at });
      }
      return { meta: { changes: 1 } };
    }
    if (this.sql.includes("UPDATE pairing_tokens SET claimed_at")) {
      const [claimed_at, token_hash] = v;
      const row = this.db.pairings.get(token_hash);
      if (row && row.claimed_at == null) { row.claimed_at = claimed_at; return { meta: { changes: 1 } }; }
      return { meta: { changes: 0 } };
    }
    throw new Error("Unexpected run() SQL: " + this.sql);
  }
}
class FakeDB {
  constructor() { this.consents = new Map(); this.pairings = new Map(); this.outbox = new Map(); }
  prepare(sql) { return new FakeStatement(this, sql); }
}
const env = (DB = new FakeDB()) => ({
  DB, FIREBASE_API_KEY: "test-key", FIREBASE_PROJECT_ID: "burgr-labb-gs",
  STORE_ID: "burgr-labb", CUSTOMER_ID_SECRET: "test-only-secret",
  ONESIGNAL_APP_ID: "test-app", ONESIGNAL_REST_API_KEY: "test-rest-key",
  PWA_ORIGIN: "https://burgr-labb-gs.web.app",
  CUSTOMER_ORIGIN: "https://burgr-labb-customer-push.jette-zuniega.workers.dev"
});
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status });
function request(path, body, headers = {}) {
  return new Request("https://worker.test" + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}
function installFetch({ notifications = [], subscription = { subscriptions: [] } } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("identitytoolkit.googleapis.com")) return jsonResponse({ users: [{ localId: "employee-test" }] });
    if (target.includes("firestore.googleapis.com")) return jsonResponse({ fields: {
      status: { stringValue: "completed" },
      guestId: { stringValue: "guest-test" },
      orderNumber: { stringValue: "TEST-ORDER" }
    } });
    if (target.includes("/users/by/external_id/")) return jsonResponse(subscription);
    if (target === "https://api.onesignal.com/notifications") {
      const payload = JSON.parse(init.body);
      notifications.push(payload);
      return jsonResponse({ id: "notification-test-id" });
    }
    throw new Error("Unexpected fetch: " + target);
  };
  return () => { globalThis.fetch = original; };
}
async function externalIdFor(guestId = "guest-test") {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-only-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("burgr-labb:" + guestId));
  return "guest_" + Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
}
async function addPairing(db, token, { claimed_at = null, guest_external_id = "guest_external_test" } = {}) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  db.pairings.set(hash, {
    token_hash: hash, guest_external_id,
    created_by_uid: "employee-test", created_at: Math.floor(Date.now() / 1000),
    expires_at: Math.floor(Date.now() / 1000) + 900, claimed_at
  });
  return hash;
}

test("UUIDv5 idempotency key is stable, valid and unique per logical order event", async () => {
  const first = await oneSignalIdempotencyKey("order_completed:order-123");
  const repeated = await oneSignalIdempotencyKey("order_completed:order-123");
  const other = await oneSignalIdempotencyKey("order_completed:order-456");
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(first, repeated);
  assert.notEqual(first, other);
});

test("repeated completed-order events enqueue and send only once after success", async () => {
  const DB = new FakeDB();
  const externalId = await externalIdFor();
  
  DB.consents.set(externalId, { consent_status: "opted_in" });
  const notifications = [];
  const restore = installFetch({ notifications });
  try {
    const runtime = env(DB);
    const headers = { authorization: "Bearer employee-token" };
    const first = await worker.fetch(request("/api/events/order-completed", { orderId: "order-123" }, headers), runtime);
    const second = await worker.fetch(request("/api/events/order-completed", { orderId: "order-123" }, headers), runtime);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(DB.outbox.size, 1);
    assert.equal([...DB.outbox.values()][0].status, "sent");
    assert.equal(notifications.length, 1);
  } finally { restore(); }
});

test("failed delivery retries with the same provider idempotency key and then succeeds", async () => {
  const DB = new FakeDB();
  DB.consents.set("guest_external_test", { consent_status: "opted_in" });
  DB.outbox.set("order_completed:retry-1", {
    event_id: "order_completed:retry-1", guest_external_id: "guest_external_test",
    event_type: "order_completed", title: "Order complete", body: "Thank you",
    status: "pending", attempts: 1, created_at: 1, sent_at: null, last_error: "temporary"
  });
  const original = globalThis.fetch;
  const keys = [];
  globalThis.fetch = async (url, init = {}) => {
    assert.equal(String(url), "https://api.onesignal.com/notifications");
    keys.push(JSON.parse(init.body).idempotency_key);
    return keys.length === 1
      ? jsonResponse({ errors: ["temporary provider error"] }, 500)
      : jsonResponse({ id: "retry-success" });
  };
  try {
    await retryPending(env(DB));
    assert.equal(DB.outbox.get("order_completed:retry-1").status, "pending");
    assert.equal(DB.outbox.get("order_completed:retry-1").attempts, 2);
    await retryPending(env(DB));
    assert.equal(DB.outbox.get("order_completed:retry-1").status, "sent");
    assert.equal(DB.outbox.get("order_completed:retry-1").attempts, 3);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
  } finally { globalThis.fetch = original; }
});

test("retry scheduler does not exceed the configured eight-attempt ceiling", async () => {
  const DB = new FakeDB();
  DB.outbox.set("order_completed:exhausted", {
    event_id: "order_completed:exhausted", guest_external_id: "guest_external_test",
    status: "pending", attempts: 8, created_at: 1
  });
  const original = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends++; return jsonResponse({ id: "should-not-send" }); };
  try {
    await retryPending(env(DB));
    assert.equal(sends, 0);
    assert.equal(DB.outbox.get("order_completed:exhausted").status, "pending");
  } finally { globalThis.fetch = original; }
});

test("revocation suppresses queued retries and later completed-order events", async () => {
  const DB = new FakeDB();
  const token = "b".repeat(64);
  const externalId = await externalIdFor();
  const hash = await addPairing(DB, token, { claimed_at: Math.floor(Date.now() / 1000), guest_external_id: externalId });
  DB.consents.set(externalId, { consent_status: "opted_in" });
  DB.outbox.set("order_completed:waiting", {
    event_id: "order_completed:waiting", guest_external_id: externalId,
    status: "pending", attempts: 1, created_at: 1
  });
  const notifications = [];
  const restore = installFetch({ notifications });
  try {
    const revoked = await worker.fetch(request("/api/revoke", { token }), env(DB));
    assert.equal(revoked.status, 200);
    assert.equal(DB.consents.get(externalId).consent_status, "revoked");
    assert.equal(DB.outbox.get("order_completed:waiting").status, "skipped");
    await retryPending(env(DB));
    assert.equal(notifications.length, 0);
    assert.equal(DB.outbox.get("order_completed:waiting").status, "skipped");
    const later = await worker.fetch(request("/api/events/order-completed", { orderId: "order-after-revoke" }, {
      authorization: "Bearer employee-token"
    }), env(DB));
    assert.equal(later.status, 200);
    assert.equal(DB.outbox.get("order_completed:order-after-revoke").status, "skipped");
    assert.equal(notifications.length, 0);
    assert.ok(DB.pairings.get(hash).claimed_at);
  } finally { restore(); }
});

test("a revocation observed at the final pre-send check suppresses the provider request", async () => {
  const DB = new FakeDB();
  const row = {
    event_id: "order_completed:revoked-during-queue",
    guest_external_id: "guest_external_test",
    title: "Order complete",
    body: "Thank you",
    status: "pending",
    attempts: 0
  };
  DB.consents.set(row.guest_external_id, { consent_status: "opted_in" });
  DB.outbox.set(row.event_id, { ...row, created_at: 1, sent_at: null, last_error: null });
  const prepare = DB.prepare.bind(DB);
  let consentReads = 0;
  DB.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.includes("SELECT consent_status FROM customer_consents")) return statement;
    return {
      bind(...values) {
        statement.bind(...values);
        return {
          async first() {
            consentReads++;
            return { consent_status: consentReads === 1 ? "opted_in" : "revoked" };
          }
        };
      }
    };
  };
  const original = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends++; return jsonResponse({ id: "must-not-send" }); };
  try {
    await sendPush(env(DB), row);
    assert.equal(consentReads, 2);
    assert.equal(sends, 0);
    assert.equal(DB.outbox.get(row.event_id).status, "skipped");
  } finally { globalThis.fetch = original; }
});

test("permission denial cannot claim the opt-in token or record consent", async () => {
  const DB = new FakeDB();
  const token = "c".repeat(64);
  const hash = await addPairing(DB, token);
  const original = globalThis.fetch;
  let lookups = 0;
  globalThis.fetch = async url => {
    if (String(url).includes("/users/by/external_id/")) { lookups++; return jsonResponse({ subscriptions: [] }); }
    throw new Error("Unexpected fetch during denied-permission flow: " + url);
  };
  try {
    const response = await worker.fetch(request("/api/consent", { token }), env(DB));
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /No consent was recorded/);
    assert.equal(lookups, 3);
    assert.equal(DB.pairings.get(hash).claimed_at, null);
    assert.equal(DB.consents.size, 0);
  } finally { globalThis.fetch = original; }
});

test("a browser-level denied permission never calls opt-in or consent endpoints", async () => {
  const html = subscribePage(env());
  const scriptStart = html.lastIndexOf("<script>") + "<script>".length;
  const scriptEnd = html.lastIndexOf("</script>");
  const inlineScript = html.slice(scriptStart, scriptEnd);
  assert.ok(inlineScript, "subscription page inline script should be present");
  const handlers = {};
  const elements = new Map();
  for (const id of ["enable", "stop", "status"]) {
    elements.set(id, {
      disabled: id === "enable",
      hidden: id === "stop",
      textContent: "",
      addEventListener(type, callback) { handlers[id + ":" + type] = callback; }
    });
  }
  let permissionRequests = 0, loginCalls = 0, optInCalls = 0, networkCalls = 0;
  const oneSignal = {
    Notifications: {
      permissionNative: "denied",
      isPushSupported: () => true,
      requestPermission: async () => { permissionRequests++; return false; }
    },
    login: async () => { loginCalls++; },
    User: { PushSubscription: { optIn: async () => { optInCalls++; } } }
  };
  const window = { Notification: { permission: "denied" }, OneSignalDeferred: [] };
  const context = {
    window, OneSignalDeferred: window.OneSignalDeferred, OneSignal: oneSignal,
    document: { getElementById: id => elements.get(id) },
    URL, location: { href: "https://customer.test/subscribe?token=" + "d".repeat(64) },
    fetch: async () => { networkCalls++; throw new Error("No network request expected"); },
    setTimeout, clearTimeout, Promise, Date, console
  };
  vm.runInNewContext(inlineScript, context);
  await handlers["enable:click"]();
  assert.equal(elements.get("enable").disabled, true);
  assert.match(elements.get("status").textContent, /Notifications are blocked/);
  assert.match(elements.get("status").textContent, /No subscription or consent was created/);
  assert.equal(permissionRequests, 0);
  assert.equal(loginCalls, 0);
  assert.equal(optInCalls, 0);
  assert.equal(networkCalls, 0);
});

test("subscription page gives a clear blocked-permission path and revokes server-side first", () => {
  const html = subscribePage(env());
  assert.match(html, /Notifications are blocked for this site/);
  assert.match(html, /No subscription or consent was created/);
  assert.match(html, /Allow notifications for this site in Chrome settings/);
  assert.ok(html.indexOf("/api/revoke") < html.indexOf("PushSubscription.optOut"));
});
