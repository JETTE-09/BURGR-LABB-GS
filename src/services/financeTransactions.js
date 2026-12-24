import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";

export function normalizeDrawerName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function drawerKey(name) {
  const normalized = normalizeDrawerName(name);
  if (!normalized) throw new Error("Enter a drawer name.");
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash = Math.imul(hash ^ normalized.charCodeAt(i), 16777619) >>> 0;
  }
  const slug = normalized.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 36) || "drawer";
  return `${slug}-${hash.toString(36)}`;
}

export async function openCashDrawerTransaction({
  db, store, drawerName, cashierName, openingCounts, openingFloat, actorUid
}) {
  if (!actorUid || !String(cashierName || "").trim()) {
    throw new Error("Drawer and cashier details are required.");
  }

  const name = String(drawerName || "").trim().replace(/\s+/g, " ");
  const key = drawerKey(name);
  const base = `stores/${store}/finance`;
  const lockRef = doc(db, `${base}/cashDrawerLocks/records/${key}`);
  const sessionRef = doc(collection(db, `${base}/cashSessions/records`));

  await runTransaction(db, async tx => {
    const lock = await tx.get(lockRef);
    if (lock.exists() && lock.data().active === true) {
      throw new Error(`The ${name} already has an open session.`);
    }

    tx.set(sessionRef, {
      drawerName: name,
      cashierName: String(cashierName).trim(),
      openingCounts: openingCounts || {},
      openingFloat: Number(openingFloat) || 0,
      status: "open",
      startedAt: serverTimestamp(),
      startedBy: actorUid,
      createdAt: serverTimestamp()
    });

    tx.set(lockRef, {
      active: true,
      sessionId: sessionRef.id,
      drawerName: name,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
  });

  return sessionRef.id;
}

export async function closeCashDrawerTransaction({
  db, store, sessionId, drawerName, closingCounts, closingFloat, actorUid
}) {
  if (!sessionId || !actorUid) throw new Error("Session details are incomplete.");

  const key = drawerKey(drawerName);
  const base = `stores/${store}/finance`;
  const lockRef = doc(db, `${base}/cashDrawerLocks/records/${key}`);
  const sessionRef = doc(db, `${base}/cashSessions/records/${sessionId}`);

  await runTransaction(db, async tx => {
    const [session, lock] = await Promise.all([
      tx.get(sessionRef),
      tx.get(lockRef)
    ]);

    if (!session.exists() || session.data().status !== "open") {
      throw new Error("This drawer session is no longer open.");
    }
    if (!lock.exists() || lock.data().active !== true ||
        lock.data().sessionId !== sessionId) {
      throw new Error("Drawer lock mismatch. Refresh before closing.");
    }

    tx.update(sessionRef, {
      closingCounts: closingCounts || {},
      closingFloat: Number(closingFloat) || 0,
      status: "closed",
      closedAt: serverTimestamp(),
      closedBy: actorUid
    });

    tx.set(lockRef, {
      active: false,
      sessionId: null,
      drawerName: String(drawerName).trim(),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
  });

  return "closed";
}
