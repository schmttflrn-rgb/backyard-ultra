import { FIREBASE_CONFIG } from "./config.js";

const app = firebase.initializeApp(FIREBASE_CONFIG);
export const auth = firebase.auth(app);
export const database = firebase.database(app);

export async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  const credential = await auth.signInAnonymously();
  return credential.user;
}

// Keep race countdowns aligned with the Realtime Database server clock.
export function subscribeToServerClock(onOffset, onError) {
  return database.ref(".info/serverTimeOffset").on("value", (snapshot) => {
    const offset = snapshot.val();
    if (Number.isFinite(offset)) onOffset(offset);
  }, onError);
}
