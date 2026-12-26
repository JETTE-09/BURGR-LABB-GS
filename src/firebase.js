import { initializeApp } from "firebase/app";
import { browserLocalPersistence, initializeAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const expectedProjectId =
  import.meta.env.MODE === "development" ? "burgr-labb-gs" :
  import.meta.env.MODE === "production" ? "off-burgrlabb" : null;

if (expectedProjectId && config.projectId !== expectedProjectId) {
  throw new Error(
    `Wrong Firebase project for ${import.meta.env.MODE} mode. Expected ${expectedProjectId}, got ${config.projectId}.`
  );
}

const requiredConfig = ["apiKey", "authDomain", "projectId", "appId"];
const missingConfig = requiredConfig.filter((key) => !config[key]);

if (missingConfig.length) {
  throw new Error(`Firebase configuration missing: ${missingConfig.join(", ")}. Check the environment file.`);
}

const app = initializeApp(config);
export const auth = initializeAuth(app, { persistence: browserLocalPersistence });
export const db = getFirestore(app);
