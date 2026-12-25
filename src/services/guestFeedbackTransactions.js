import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { requireActorUid, requireText } from "./recordValidation.js";

const FEEDBACK_TYPES = Object.freeze(["feedback", "complaint"]);

export async function createGuestFeedbackTransaction({
  db, store, guestId, salesOrderId = "", type = "feedback",
  subject, message, rating = null, actorUid
}) {
  assertStoreId(store);
  const actor = requireActorUid(actorUid, "A signed-in employee");
  const cleanGuestId = requireText(guestId, "Customer profile");
  const cleanType = requireText(type, "Feedback type").toLowerCase();
  if (!FEEDBACK_TYPES.includes(cleanType)) {
    throw new Error("Select feedback or complaint.");
  }
  const cleanSubject = requireText(subject, "Subject");
  const cleanMessage = requireText(message, "Message");
  if (cleanSubject.length > 120) throw new Error("Subject must be 120 characters or fewer.");
  if (cleanMessage.length > 4000) throw new Error("Message must be 4,000 characters or fewer.");

  const cleanSalesOrderId = String(salesOrderId || "").trim();
  const cleanRating = rating === null || rating === undefined || rating === ""
    ? null : Number(rating);
  if (cleanRating !== null &&
      (!Number.isInteger(cleanRating) || cleanRating < 1 || cleanRating > 5)) {
    throw new Error("Rating must be a whole number from 1 to 5.");
  }

  const guestRef = doc(db, "stores", store, "guests", cleanGuestId);
  const saleRef = cleanSalesOrderId
    ? doc(db, "stores", store, "sales", cleanSalesOrderId)
    : null;
  const feedbackRef = doc(collection(db, "stores", store, "guests", "feedback", "records"));

  return runTransaction(db, async tx => {
    const [guestSnap, saleSnap] = await Promise.all([
      tx.get(guestRef),
      ...(saleRef ? [tx.get(saleRef)] : [])
    ]);
    if (!guestSnap.exists()) throw new Error("Customer profile no longer exists.");
    if (saleRef && !saleSnap.exists()) throw new Error("The linked POS transaction no longer exists.");
    if (saleRef && saleSnap.data().guestId !== cleanGuestId) {
      throw new Error("The linked POS transaction belongs to a different customer.");
    }

    const now = serverTimestamp();
    const guestName = guestSnap.data().name || guestSnap.data().fullName || "";
    tx.set(feedbackRef, {
      feedbackId: feedbackRef.id,
      guestId: cleanGuestId,
      guestName,
      salesOrderId: cleanSalesOrderId || null,
      type: cleanType,
      subject: cleanSubject,
      message: cleanMessage,
      rating: cleanRating,
      status: "open",
      ...buildRecordMetadata({ actorUid: actor, timestamp: now })
    });
    const auditRef = doc(collection(db, "stores", store, "auditLogs"));
    tx.set(auditRef, buildAuditRecord({
      action: "guest_feedback_recorded",
      entityType: "guest_feedback",
      entityId: feedbackRef.id,
      actorUid: actor,
      sourceModule: "guest-experience",
      createdAt: now,
      details: {
        guestId: cleanGuestId,
        salesOrderId: cleanSalesOrderId || null,
        type: cleanType,
        rating: cleanRating
      }
    }));
    return feedbackRef.id;
  });
}
