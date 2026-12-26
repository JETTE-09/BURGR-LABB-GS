const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const TOKEN_TTL_SECONDS = 15 * 60;
const MAX_ATTEMPTS = 8;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function text(value, status = 200, headers = {}) {
  return new Response(value, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });
}
function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = [env.PWA_ORIGIN, env.CUSTOMER_ORIGIN].filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "Authorization,Content-Type",
    "access-control-max-age": "600",
    "vary": "Origin"
  };
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function firebaseUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error("Sign in is required.");
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ idToken: match[1] })
  });
  if (!response.ok) throw new Error("Firebase session could not be verified.");
  const payload = await response.json();
  const user = payload.users?.[0];
  if (!user?.localId || user.disabled) throw new Error("The Firebase account is not active.");
  return { uid: user.localId, idToken: match[1] };
}
async function firestoreDocument(env, idToken, segments) {
  const path = segments.map(encodeURIComponent).join("/");
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/${path}`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${idToken}` } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("The signed-in employee cannot verify this business record.");
  return response.json();
}
function field(document, name) {
  const value = document?.fields?.[name];
  if (!value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("timestampValue" in value) return value.timestampValue;
  return null;
}
async function guestExternalId(env, guestId) {
  return `guest_${await hmac(`${env.STORE_ID}:${guestId}`, env.CUSTOMER_ID_SECRET)}`;
}
async function oneSignalUser(env, externalId) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("OneSignal API timeout"), 5000);
  try {
    const response = await fetch(
      `https://api.onesignal.com/apps/${encodeURIComponent(env.ONESIGNAL_APP_ID)}/users/by/external_id/${encodeURIComponent(externalId)}`,
      {
        headers: { authorization: `Key ${env.ONESIGNAL_REST_API_KEY}` },
        signal: controller.signal
      }
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      const status = response.status;
      throw new Error(`OneSignal API returned HTTP ${status} while verifying the subscription.`);
    }
    return response.json();
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("OneSignal API request timed out during subscription verification.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
function activeWebPushDiagnostic(user) {
  const subscriptions = Array.isArray(user?.subscriptions) ? user.subscriptions : [];
  // OneSignal's View User API returns platform enum values (e.g. ChromePush),
  // while its dashboard groups these under the Web Push channel.
  const webPushTypes = new Set([
    "chromepush",
    "firefoxpush",
    "safaripush",
    "safarilegacypush",
    "chromeextensionpush",
    "windows push",
    "windowspush"
  ]);
  const webPush = subscriptions.filter(subscription =>
    webPushTypes.has(String(subscription?.type || "").trim().toLowerCase())
  );
  const active = webPush.some(subscription => {
    const notificationTypes = Number(subscription.notification_types);
    return subscription.enabled !== false &&
      Number.isFinite(notificationTypes) &&
      notificationTypes > 0 &&
      typeof subscription.token === "string" &&
      subscription.token.length > 0;
  });
  return {
    active,
    userFound: Boolean(user),
    subscriptionCount: subscriptions.length,
    subscriptionTypes: subscriptions.map(subscription => String(subscription?.type || "unknown")),
    webPushCount: webPush.length,
    webPush: webPush.map(subscription => ({
      type: String(subscription?.type || "unknown"),
      notificationTypes: subscription.notification_types ?? null,
      enabled: subscription.enabled ?? null,
      tokenPresent: typeof subscription.token === "string" && subscription.token.length > 0
    }))
  };
}
async function waitForActiveWebPush(env, externalId) {
  let diagnostic = activeWebPushDiagnostic(null);
  // OneSignal identity and subscription changes are eventually consistent.
  // Allow the SDK's login/opt-in update to reach the View User API before
  // deciding that no consent can be recorded.
  for (let attempt = 0; attempt < 3; attempt++) {
    const user = await oneSignalUser(env, externalId);
    diagnostic = activeWebPushDiagnostic(user);
    if (diagnostic.active) return diagnostic;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return diagnostic;
}
async function oneSignalIdempotencyKey(eventId) {
  // Stable UUIDv5 derived from the logical event identity.
  const namespace = Uint8Array.from([
    0x6b,0xa7,0xb8,0x10,0x9d,0xad,0x11,0xd1,
    0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8
  ]);
  const name = new TextEncoder().encode(
    `burgr-labb:onesignal:${eventId}`
  );
  const input = new Uint8Array(namespace.length + name.length);
  input.set(namespace);
  input.set(name, namespace.length);

  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-1", input)
  );
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;

  const hex = Array.from(digest.slice(0, 16),
    b => b.toString(16).padStart(2, "0")).join("");

  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

async function sendPush(env, row) {
  const consent = await env.DB.prepare(
    "SELECT consent_status FROM customer_consents WHERE guest_external_id = ?"
  ).bind(row.guest_external_id).first();
  if (consent?.consent_status !== "opted_in") {
    await env.DB.prepare("UPDATE push_outbox SET status='skipped' WHERE event_id=? AND status='pending'")
      .bind(row.event_id).run();
    return;
  }
  const idempotencyKey = await oneSignalIdempotencyKey(row.event_id);
  // Recheck immediately before the provider request to close the window
  // between the first consent read and the outbound network call.
  const latestConsent = await env.DB.prepare(
    "SELECT consent_status FROM customer_consents WHERE guest_external_id = ?"
  ).bind(row.guest_external_id).first();
  if (latestConsent?.consent_status !== "opted_in") {
    await env.DB.prepare("UPDATE push_outbox SET status='skipped' WHERE event_id=? AND status='pending'")
      .bind(row.event_id).run();
    return;
  }
  const response = await fetch("https://api.onesignal.com/notifications", {
    method: "POST",
    headers: {
      authorization: `Key ${env.ONESIGNAL_REST_API_KEY}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      app_id: env.ONESIGNAL_APP_ID,
      target_channel: "push",
      include_aliases: { external_id: [row.guest_external_id] },
      headings: { en: row.title },
      contents: { en: row.body },
      idempotency_key: idempotencyKey
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.errors?.[0] || "OneSignal delivery request failed.");
  // HTTP 200 can still mean no subscribed recipients. Do not mark that as sent.
  if (typeof result.id !== "string" || !result.id) {
    throw new Error(
      Array.isArray(result.errors) && result.errors.length
        ? String(result.errors[0])
        : "OneSignal accepted the request but returned no notification ID; no subscribed recipient was confirmed."
    );
  }
  await env.DB.prepare(
    "UPDATE push_outbox SET status='sent', sent_at=?, attempts=attempts+1, last_error=NULL WHERE event_id=? AND status='pending'"
  ).bind(Date.now(), row.event_id).run();
}
async function queueOrderEvent(request, env) {
  const { uid, idToken } = await firebaseUser(request, env);
  const body = await request.json();
  const orderId = String(body.orderId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(orderId)) return json({ error: "A valid order ID is required." }, 400);
  const sale = await firestoreDocument(env, idToken, ["stores", env.STORE_ID, "sales", orderId]);
  if (!sale) return json({ error: "Sales order not found." }, 404);
  if (field(sale, "status") !== "completed") return json({ error: "Only completed orders can trigger customer push notifications." }, 409);
  const guestId = field(sale, "guestId");
  if (!guestId) return json({ accepted: true, skipped: "No linked customer profile." });
  const externalId = await guestExternalId(env, guestId);
  // One logical completion event per sales order, independent of later metadata updates.
  const eventId = `order_completed:${orderId}`;
  const title = "Your BURGR LABB order is complete";
  const orderNumber = field(sale, "orderNumber") || orderId;
  const message = `Order ${String(orderNumber).slice(0, 48)} has been marked completed. Thank you!`;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO push_outbox(event_id,guest_external_id,event_type,title,body,status,created_at) VALUES(?,?,?,?,?,'pending',?)"
  ).bind(eventId, externalId, "order_completed", title, message, Date.now()).run();
  const row = await env.DB.prepare("SELECT * FROM push_outbox WHERE event_id=?").bind(eventId).first();
  if (row?.status === "pending") {
    try { await sendPush(env, row); }
    catch (error) {
      await env.DB.prepare(
        "UPDATE push_outbox SET attempts=attempts+1,last_error=? WHERE event_id=?"
      ).bind(String(error.message || error).slice(0, 500), eventId).run();
    }
  }
  return json({ accepted: true, eventId, actorUid: uid });
}
async function createPairing(request, env) {
  const { uid, idToken } = await firebaseUser(request, env);
  const body = await request.json();
  const guestId = String(body.guestId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(guestId)) return json({ error: "A valid customer profile ID is required." }, 400);
  const guest = await firestoreDocument(env, idToken, ["stores", env.STORE_ID, "guests", guestId]);
  if (!guest) return json({ error: "Customer profile not found or not accessible." }, 404);
  const token = randomToken();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO pairing_tokens(token_hash,guest_external_id,created_by_uid,created_at,expires_at) VALUES(?,?,?,?,?)"
  ).bind(await sha256(token), await guestExternalId(env, guestId), uid, now, now + TOKEN_TTL_SECONDS).run();
  return json({
    url: `${env.CUSTOMER_ORIGIN.replace(/\/$/, "")}/subscribe?token=${token}`,
    expiresAt: new Date((now + TOKEN_TTL_SECONDS) * 1000).toISOString()
  });
}
async function pairingRecord(env, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return env.DB.prepare(
    "SELECT * FROM pairing_tokens WHERE token_hash=? AND expires_at>? AND claimed_at IS NULL"
  ).bind(await sha256(token), Math.floor(Date.now() / 1000)).first();
}
async function claimPairing(request, env) {
  const { token } = await request.json();
  const row = await pairingRecord(env, token);
  if (!row) return json({ error: "This customer link is invalid, expired, or already used." }, 410);
  return json({ externalId: row.guest_external_id });
}
async function recordConsent(request, env) {
  const { token } = await request.json();
  const row = await pairingRecord(env, token);
  if (!row) return json({ error: "This customer link is invalid, expired, or already used." }, 410);
  const verification = await waitForActiveWebPush(env, row.guest_external_id);
  if (!verification.active) return json({
    error: "OneSignal has not confirmed an active Web Push subscription. No consent was recorded.",
    diagnostic: verification
  }, 409);
  const now = Date.now();
  const claimed = await env.DB.prepare(
    "UPDATE pairing_tokens SET claimed_at=? WHERE token_hash=? AND claimed_at IS NULL AND expires_at>?"
  ).bind(Math.floor(now / 1000), row.token_hash, Math.floor(now / 1000)).run();
  if (!claimed.meta?.changes) return json({ error: "This customer link has already been used." }, 409);
  await env.DB.prepare(
    "INSERT INTO customer_consents(guest_external_id,consent_status,consented_at,customer_origin,onesignal_verified_at,updated_at) VALUES(?,'opted_in',?,?,?,?) ON CONFLICT(guest_external_id) DO UPDATE SET consent_status='opted_in',consented_at=excluded.consented_at,revoked_at=NULL,customer_origin=excluded.customer_origin,onesignal_verified_at=excluded.onesignal_verified_at,updated_at=excluded.updated_at"
  ).bind(row.guest_external_id, now, env.CUSTOMER_ORIGIN, now, now).run();
  return json({ consent: "opted_in" });
}
async function revokeConsent(request, env) {
  const { token } = await request.json();
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return json({ error: "This customer link is invalid." }, 410);
  // Once a pairing token has been claimed, retain it as the customer's
  // consent-management credential so they can revoke consent after the
  // 15-minute opt-in window has elapsed.
  const row = await env.DB.prepare(
    "SELECT * FROM pairing_tokens WHERE token_hash=?"
  ).bind(await sha256(token)).first();
  if (!row?.claimed_at) return json({ error: "This customer link has not been activated." }, 409);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO customer_consents(guest_external_id,consent_status,revoked_at,customer_origin,updated_at) VALUES(?,'revoked',?,?,?) ON CONFLICT(guest_external_id) DO UPDATE SET consent_status='revoked',revoked_at=excluded.revoked_at,updated_at=excluded.updated_at"
  ).bind(row.guest_external_id, now, env.CUSTOMER_ORIGIN, now).run();
  // Revoke is authoritative on the server: immediately suppress every queued
  // event for this customer. A delivery already in flight cannot be recalled.
  await env.DB.prepare(
    "UPDATE push_outbox SET status='skipped',last_error='Consent revoked before delivery' WHERE guest_external_id=? AND status='pending'"
  ).bind(row.guest_external_id).run();
  return json({ consent: "revoked" });
}
function subscribePage(env) {
  const appId = String(env.ONESIGNAL_APP_ID || "").replace(/[^a-f0-9-]/gi, "");
  const apiOrigin = env.CUSTOMER_ORIGIN.replace(/\/$/, "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>BURGR LABB order updates</title><style>body{font:16px system-ui;background:#f2f1ef;color:#302b26;margin:0;display:grid;min-height:100vh;place-items:center}.panel{background:white;border:1px solid #ded8d0;border-radius:16px;padding:28px;max-width:420px;margin:20px;box-shadow:0 8px 30px #302b2612}h1{font-size:22px}p{line-height:1.5;color:#62594f}button{width:100%;padding:14px;border:0;border-radius:10px;background:#756453;color:white;font-weight:650;font-size:16px}button:disabled{opacity:.5}#status{min-height:48px;font-size:14px}</style><script src="https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js" defer></script></head><body><main class="panel"><h1>Get BURGR LABB order updates</h1><p>Choose whether to receive push notifications about your orders. You can turn notifications off at any time in your browser settings.</p><p>We use your subscription only for updates connected to your customer profile. We do not send promotions through this service.</p><button id="enable" disabled>Enable order updates</button><button id="stop" hidden type="button" style="margin-top:10px;background:#eee;color:#302b26">Turn off order updates</button><p id="status" role="status" aria-live="polite">Preparing secure connection…</p></main><script>
const token=new URL(location.href).searchParams.get("token");const button=document.getElementById("enable");const stop=document.getElementById("stop");const status=document.getElementById("status");let externalId=null;
const say=(message)=>status.textContent=message;
window.OneSignalDeferred=window.OneSignalDeferred||[];
OneSignalDeferred.push(async function(OneSignal){
 try{
  await OneSignal.init({appId:"${appId}",allowLocalhostAsSecureOrigin:false});
  const response=await fetch("${apiOrigin}/api/claim",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"This link is no longer valid.");
  externalId=data.externalId;button.disabled=false;say("Your secure link is ready. Select the button only if you want to enable order updates.");
 }catch(error){say(error.message||"Unable to prepare notifications.");}
});
function withTimeout(promise, label, milliseconds=15000) {
 return Promise.race([
  promise,
  new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+" timed out. Please reload the page and try again.")),milliseconds))
 ]);
}
button.addEventListener("click",async()=>{
 button.disabled=true;
 try{
  say("Step 1 of 4: Checking browser notification permission…");
  const nativePermission=window.Notification?window.Notification.permission:"unsupported";
  const sdkNativePermission=OneSignal.Notifications.permissionNative||"unknown";
  const pushSupported=OneSignal.Notifications.isPushSupported();
  if(nativePermission==="denied"){
   button.disabled=true;
   throw new Error("Notifications are blocked for this site in your browser. No subscription or consent was created. To opt in later, allow notifications for this site in Chrome settings, then reload this link.");
  }
  if(!pushSupported||nativePermission==="unsupported"){
   button.disabled=true;
   throw new Error("This browser or device does not support Web Push notifications. No subscription or consent was created.");
  }
  const requestGranted=nativePermission==="granted"||
   await withTimeout(OneSignal.Notifications.requestPermission(),"Browser permission request",30000);
  const permissionAfterRequest=window.Notification?window.Notification.permission:"unsupported";
  if(!(requestGranted||OneSignal.Notifications.permission||permissionAfterRequest==="granted")){
   if(permissionAfterRequest==="denied")button.disabled=true;
   throw new Error(permissionAfterRequest==="denied"
    ? "Notifications were blocked in the browser. No subscription or consent was created. Allow notifications for this site in Chrome settings, then reload this link."
    : "Notification permission was not granted. No subscription or consent was created. You can choose Enable order updates again if you change your mind.");
  }
  say("Step 2 of 4: Linking this browser to your customer profile…");
  await withTimeout(OneSignal.login(externalId),"OneSignal customer linking");
  say("Step 3 of 4: Registering this browser for order updates…");
  await withTimeout(OneSignal.User.PushSubscription.optIn(),"OneSignal push opt-in",20000);
  const started=Date.now();let subscriptionId=null;
  while(Date.now()-started<15000){
   subscriptionId=OneSignal.User.PushSubscription.id;
   if(subscriptionId)break;
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  if(!subscriptionId)throw new Error("OneSignal did not provide a browser subscription ID. Check Chrome notification and site settings, then reload and try again.");
  say("Step 4 of 4: Verifying your subscription securely…");
  const response=await withTimeout(fetch("${apiOrigin}/api/consent",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})}),"Server verification",30000);
  const data=await response.json();if(!response.ok){const detail=data.diagnostic?" Diagnostics: "+JSON.stringify(data.diagnostic):"";throw new Error((data.error||"Consent could not be verified.")+detail);}
  say("You're subscribed to BURGR LABB order updates. You can turn them off at any time.");
  stop.hidden=false;
 }catch(error){
  const permission=window.Notification?window.Notification.permission:"unsupported";
  if(permission==="denied")button.disabled=true;
  say(error.message||"Subscription could not be completed. Reload the page and try again.");
  if(permission!=="denied")button.disabled=false;
 }
});
stop.addEventListener("click",async()=>{
 stop.disabled=true;
 try{
  // Revoke server-side first so an SDK/browser failure cannot leave consent active.
  const response=await fetch("${apiOrigin}/api/revoke",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Consent could not be revoked.");
  stop.hidden=true;
  try{
   await OneSignal.User.PushSubscription.optOut();
   say("Order update notifications are turned off. You can also manage browser permissions in your device settings.");
  }catch(_error){
   say("Order update messages are disabled for your customer profile. To remove this browser subscription too, turn off notifications for this site in your browser settings.");
  }
 }catch(error){say(error.message||"Unable to turn off notifications.");stop.disabled=false;}
});
</script></body></html>`;
}
async function handle(request, env) {
  const originHeaders = cors(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: originHeaders });
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "customer-push" });
  if (request.method === "GET" && url.pathname === "/OneSignalSDKWorker.js") {
    return new Response('importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");', {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=300",
        "service-worker-allowed": "/",
        "x-content-type-options": "nosniff"
      }
    });
  }
  if (request.method === "GET" && url.pathname === "/subscribe") {
    return new Response(subscribePage(env), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self' https://cdn.onesignal.com; script-src 'self' 'unsafe-inline' https://cdn.onesignal.com; connect-src 'self' https://api.onesignal.com https://cdn.onesignal.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });
  }
  if (!url.pathname.startsWith("/api/")) return text("Not found.", 404);
  if (originHeaders["access-control-allow-origin"] === undefined && request.headers.has("Origin")) return json({ error: "Origin not allowed." }, 403);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    if (url.pathname === "/api/pair") return withHeaders(await createPairing(request, env), originHeaders);
    if (url.pathname === "/api/claim") return withHeaders(await claimPairing(request, env), originHeaders);
    if (url.pathname === "/api/consent") return withHeaders(await recordConsent(request, env), originHeaders);
    if (url.pathname === "/api/revoke") return withHeaders(await revokeConsent(request, env), originHeaders);
    if (url.pathname === "/api/events/order-completed") return withHeaders(await queueOrderEvent(request, env), originHeaders);
    return withHeaders(json({ error: "Not found." }, 404), originHeaders);
  } catch (error) {
    return withHeaders(json({ error: String(error.message || error).slice(0, 240) }, 401), originHeaders);
  }
}
function withHeaders(response, headers) {
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}
async function retryPending(env) {
  const rows = await env.DB.prepare(
    "SELECT * FROM push_outbox WHERE status='pending' AND attempts < ? ORDER BY created_at LIMIT 50"
  ).bind(MAX_ATTEMPTS).all();
  for (const row of rows.results || []) {
    try { await sendPush(env, row); }
    catch (error) {
      await env.DB.prepare("UPDATE push_outbox SET attempts=attempts+1,last_error=? WHERE event_id=?")
        .bind(String(error.message || error).slice(0, 500), row.event_id).run();
    }
  }
}
export { handle, oneSignalIdempotencyKey, retryPending, sendPush, subscribePage };
export default {
  fetch(request, env) { return handle(request, env); },
  scheduled(_event, env, ctx) { ctx.waitUntil(retryPending(env)); }
};
