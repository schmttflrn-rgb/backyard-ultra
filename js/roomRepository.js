import {
  get,
  onValue,
  ref,
  runTransaction,
  update
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { database } from "./firebaseClient.js";
import { ROOM_LETTERS } from "./config.js";

function makeRoomCode() {
  const randomValues = new Uint8Array(4);
  crypto.getRandomValues(randomValues);
  return Array.from(
    randomValues,
    (value) => ROOM_LETTERS[value % ROOM_LETTERS.length]
  ).join("");
}

// Centralize Realtime Database access so UI workflows stay persistence-agnostic.
export const roomRepository = {
  async create(start) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const code = makeRoomCode();
      const result = await runTransaction(
        ref(database, `rooms/${code}`),
        (currentRoom) => {
          if (currentRoom !== null) return;
          return {
            start: { ...start, createdAt: Date.now() },
            status: "setup"
          };
        },
        { applyLocally: false }
      );
      if (result.committed) return code;
    }
    throw new Error("Could not find an unused room code. Please try again.");
  },

  read(code) {
    return get(ref(database, `rooms/${code}`));
  },

  subscribe(code, onRoom, onError) {
    return onValue(ref(database, `rooms/${code}`), onRoom, onError);
  },

  subscribeParticipants(code, onParticipants, onError) {
    return onValue(ref(database, `rooms/${code}/participants`), onParticipants, onError);
  },

  lockLoop(code, loop) {
    return update(ref(database, `rooms/${code}`), { loop, status: "ready" });
  },

  async startRace(code, startedAt) {
    const roomRef = ref(database, `rooms/${code}`);
    const roomSnapshot = await get(roomRef);
    const room = roomSnapshot.val();
    if (!room || room.status !== "ready" || !room.loop) {
      const message = room?.status === "running"
        ? "The race has already started."
        : "The room must have a locked loop before it can start.";
      throw new Error(message);
    }

    const result = await runTransaction(
      ref(database, `rooms/${code}/raceStartedAt`),
      (currentStart) => {
        if (currentStart != null) return;
        return startedAt;
      },
      { applyLocally: false }
    );

    let canonicalStart = result.committed ? result.snapshot.val() : null;
    if (!Number.isFinite(canonicalStart)) {
      const existingStart = await get(ref(database, `rooms/${code}/raceStartedAt`));
      canonicalStart = existingStart.val();
    }
    if (!Number.isFinite(canonicalStart)) {
      throw new Error("Could not claim a shared race start time.");
    }

    await update(roomRef, { status: "running" });
    return canonicalStart;
  },

  updateParticipant(code, id, participant) {
    return update(ref(database, `rooms/${code}/participants/${id}`), participant);
  }
};
