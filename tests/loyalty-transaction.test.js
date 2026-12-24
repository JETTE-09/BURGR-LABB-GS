import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  doc, getDoc, setDoc, deleteDoc, runTransaction, serverTimestamp
} from "firebase/firestore";
import {
  prepareLoyaltyReward, applyLoyaltyReward
} from "../src/services/loyaltyTransaction.js";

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
      rules: "rules_version = '2'; service cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if true; } } }"
    }
  });
});

after(async () => {
  await env?.cleanup();
});

async function fixture(balance = 0) {
  const id = `loyalty-test-${++sequence}`;
  const db = env.unauthenticatedContext().firestore();
  const guestRef = doc(db, `stores/${store}/guests/${id}`);
  await setDoc(guestRef, {
    name: "Test Guest",
    loyaltyPoints: balance
  });
  return { db, id, guestRef };
}

async function reward(f, orderId, total) {
  return runTransaction(f.db, async tx => {
    const prepared = await prepareLoyaltyReward(tx, {
      db: f.db, store, orderId, guestId: f.id, total
    });
    applyLoyaltyReward(tx, prepared, {
      orderNumber: orderId,
      actorUid: "test-user",
      now: serverTimestamp()
    });
    return prepared?.points || 0;
  });
}

test("awards only complete ₱100 units and records the guest balance", async () => {
  const f = await fixture(3);
  assert.equal(await reward(f, "order-100", 99.99), 0);
  assert.equal(await reward(f, "order-200", 250), 2);

  const guest = (await getDoc(f.guestRef)).data();
  assert.equal(guest.loyaltyPoints, 5);

  const ledger = await getDoc(doc(
    f.db, `stores/${store}/guests/loyalty/records/sale_order-200`
  ));
  assert.equal(ledger.exists(), true);
  assert.equal(ledger.data().change, 2);
  assert.equal(ledger.data().before, 3);
  assert.equal(ledger.data().after, 5);
  assert.equal(ledger.data().type, "purchase_reward");
});

test("does not create a reward for a missing guest", async () => {
  const f = await fixture();
  await deleteDoc(f.guestRef);
  assert.equal(await reward(f, "missing-guest-order", 500), 0);
});

test("the same sale cannot award points twice", async () => {
  const f = await fixture(0);
  assert.equal(await reward(f, "duplicate-order", 300), 3);
  assert.equal(await reward(f, "duplicate-order", 300), 0);

  const guest = (await getDoc(f.guestRef)).data();
  assert.equal(guest.loyaltyPoints, 3);

  const ledger = await getDoc(doc(
    f.db, `stores/${store}/guests/loyalty/records/sale_duplicate-order`
  ));
  assert.equal(ledger.data().change, 3);
});
