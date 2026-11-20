import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getDatabase,
  onValue,
  ref
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { FIREBASE_CONFIG } from "./config.js";

const app = initializeApp(FIREBASE_CONFIG);
export const database = getDatabase(app);

// Keep race countdowns aligned with the Realtime Database server clock.
export function subscribeToServerClock(onOffset, onError) {
  return onValue(ref(database, ".info/serverTimeOffset"), (snapshot) => {
    const offset = snapshot.val();
    if (Number.isFinite(offset)) onOffset(offset);
  }, onError);
}
