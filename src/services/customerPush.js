import { getIdToken } from "firebase/auth";
import { auth } from "../firebase";

const endpoint = String(import.meta.env.VITE_CUSTOMER_PUSH_API_URL || "").replace(/\/$/, "");

async function authenticatedPost(path, payload) {
  if (!endpoint) throw new Error("Customer push service is not configured for this environment.");
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before creating a customer opt-in link.");
  const idToken = await getIdToken(user);
  const response = await fetch(`${endpoint}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Customer push service request failed.");
  return result;
}

export function createCustomerPushPairing(guestId) {
  return authenticatedPost("/api/pair", { guestId });
}

export async function notifyCompletedOrder(orderId) {
  if (!endpoint || !orderId || !auth.currentUser) return { skipped: true };
  try {
    return await authenticatedPost("/api/events/order-completed", { orderId });
  } catch (error) {
    // Notification delivery must never roll back or misreport a committed sale.
    console.warn("Customer push notification request was not accepted:", error?.message || error);
    return { accepted: false, error: error?.message || "Notification request failed." };
  }
}
