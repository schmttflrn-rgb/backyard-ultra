import { auth, database, ensureSignedIn } from "./firebaseClient.js";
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
    const user = await ensureSignedIn();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const code = makeRoomCode();
      const result = await database.ref(`rooms/${code}`).transaction(
        (currentRoom) => {
          if (currentRoom !== null) return;
          return {
            start: { ...start, createdAt: Date.now() },
            status: "setup",
            hostUid: user.uid
          };
        },
        null,
        false
      );
      if (result.committed) return code;
    }
    throw new Error("Could not find an unused room code. Please try again.");
  },

  read(code) {
    return database.ref(`rooms/${code}`).once("value");
  },

  subscribe(code, onRoom, onError) {
    return database.ref(`rooms/${code}`).on("value", onRoom, onError);
  },

  subscribeParticipants(code, onParticipants, onError) {
    return database.ref(`rooms/${code}/participants`).on("value", onParticipants, onError);
  },

  unsubscribe(code) {
    database.ref(`rooms/${code}`).off();
    database.ref(`rooms/${code}/participants`).off();
  },

  lockLoop(code, loop) {
    return database.ref(`rooms/${code}`).update({ loop, status: "ready" });
  },

  async startRace(code, startedAt) {
    const roomRef = database.ref(`rooms/${code}`);
    const roomSnapshot = await roomRef.once("value");
    const room = roomSnapshot.val();
    if (!room || room.status !== "ready" || !room.loop) {
      const message = room?.status === "running"
        ? "The race has already started."
        : "The room must have a locked loop before it can start.";
      throw new Error(message);
    }

    const result = await roomRef.child("raceStartedAt").transaction(
      (currentStart) => {
        if (currentStart != null) return;
        return startedAt;
      },
      null,
      false
    );

    let canonicalStart = result.committed ? result.snapshot.val() : null;
    if (!Number.isFinite(canonicalStart)) {
      const existingStart = await roomRef.child("raceStartedAt").once("value");
      canonicalStart = existingStart.val();
    }
    if (!Number.isFinite(canonicalStart)) {
      throw new Error("Could not claim a shared race start time.");
    }

    await roomRef.update({ status: "running" });
    return canonicalStart;
  },

  updateParticipant(code, id, participant) {
    if (!auth.currentUser || auth.currentUser.uid !== id) {
      return Promise.reject(new Error("Participant identity mismatch."));
    }
    return database.ref(`rooms/${code}/participants/${id}`).update(participant);
  }
};
