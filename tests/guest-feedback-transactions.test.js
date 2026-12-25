import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { createGuestFeedbackTransaction } from "../src/services/guestFeedbackTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
let env;
let sequence = 0;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: fs.readFileSync("firestore.rules", "utf8")
    }
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/members/manager`), {
      active: true,
      role: "manager",
      permissions: Object.fromEntries(
        ["sales", "guests", "admin"].map(key => [
          key, { read: true, write: true, manage: true, auditRead: true }
        ])
      )
    });
  });
});

after(async () => { await env?.cleanup(); });

async function fixture() {
  const id = `feedback-test-${++sequence}`;
  const guestId = `guest-${id}`;
  const saleId = `sale-${id}`;
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, `stores/${store}/guests/${guestId}`), {
      name: "Existing Guest", loyaltyPoints: 0
    });
    await setDoc(doc(db, `stores/${store}/sales/${saleId}`), {
      guestId, status: "completed", total: 150
    });
  });
  return {
    db: env.authenticatedContext("manager").firestore(),
    guestId,
    saleId,
    base: `stores/${store}`
  };
}

test("records feedback against the existing guest and matching POS sale atomically", async () => {
  const f = await fixture();
  const id = await createGuestFeedbackTransaction({
    db: f.db, store, guestId: f.guestId, salesOrderId: f.saleId,
    type: "feedback", subject: "Service experience",
    message: "Order was accurate and service was helpful.", rating: 5,
    actorUid: "manager"
  });

  const record = (await getDoc(doc(f.db, `${f.base}/guests/feedback/records/${id}`))).data();
  assert.equal(record.guestId, f.guestId);
  assert.equal(record.guestName, "Existing Guest");
  assert.equal(record.salesOrderId, f.saleId);
  assert.equal(record.type, "feedback");
  assert.equal(record.rating, 5);
  assert.equal(record.status, "open");

  const audit = await getDocs(collection(f.db, `${f.base}/auditLogs`));
  assert.equal(audit.docs.some(s => s.data().entityId === id &&
    s.data().action === "guest_feedback_recorded"), true);
});

test("rejects a POS sale linked to another guest without writing a feedback record", async () => {
  const f = await fixture();
  await setDoc(doc(f.db, `${f.base}/sales/unrelated-sale`), {
    guestId: "different-guest", status: "completed", total: 100
  });
  await assert.rejects(
    createGuestFeedbackTransaction({
      db: f.db, store, guestId: f.guestId, salesOrderId: "unrelated-sale",
      type: "complaint", subject: "Wrong order",
      message: "This sale is not linked to this profile.", actorUid: "manager"
    }),
    /linked POS transaction belongs to a different customer/
  );
  const rows = await getDocs(collection(f.db, `${f.base}/guests/feedback/records`));
  assert.equal(rows.docs.filter(row => row.data().guestId === f.guestId).length, 0);
});

test("rejects invalid ratings, empty messages and missing guest profiles", async () => {
  const f = await fixture();
  await assert.rejects(createGuestFeedbackTransaction({
    db: f.db, store, guestId: f.guestId, subject: "Rating",
    message: "Invalid rating.", rating: 6, actorUid: "manager"
  }), /Rating must be a whole number/);
  await assert.rejects(createGuestFeedbackTransaction({
    db: f.db, store, guestId: f.guestId, subject: "Missing message",
    message: "   ", actorUid: "manager"
  }), /Message is required/);
  await assert.rejects(createGuestFeedbackTransaction({
    db: f.db, store, guestId: "missing-guest", subject: "Missing profile",
    message: "This must not be saved.", actorUid: "manager"
  }), /Customer profile no longer exists/);
  const rows = await getDocs(collection(f.db, `${f.base}/guests/feedback/records`));
  assert.equal(rows.docs.filter(row => row.data().guestId === f.guestId).length, 0);
});
