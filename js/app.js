import {
  BASE_RADIUS_M,
  LOOP_START_GRACE_MS,
  LOCATION_SYNC_INTERVAL_MS,
  STALE_PARTICIPANT_MS
} from "./config.js";
import { subscribeToServerClock } from "./firebaseClient.js";
import { roomRepository } from "./roomRepository.js";
import {
  calculateDistanceToBase,
  calculateLoopLengthM,
  closedLoopFrom,
  formatCountdown,
  getMissedLoopStartNumber as calculateMissedLoopStartNumber,
  getParticipantRaceStats as calculateParticipantRaceStats,
  getParticipantStateLabel as calculateParticipantStateLabel,
  getRaceTiming as calculateRaceTiming
} from "./raceLogic.js";
import { generateLoop } from "./routeService.js";
import { createMapView } from "./mapView.js";

let serverTimeOffsetMs = 0;

const statusEl = document.getElementById("status");
const loopLengthEl = document.getElementById("loopLength");
const startButton = document.getElementById("startTracking");
const generateLoopButton = document.getElementById("generateLoop");
const createRaceButton = document.getElementById("createRace");
const joinRaceButton = document.getElementById("joinRace");
const hostPanel = document.getElementById("hostPanel");
const runnerPanel = document.getElementById("runnerPanel");
const hostRoomInfo = document.getElementById("hostRoomInfo");
const hostLoopControls = document.getElementById("hostLoopControls");
const roomCodeDisplay = document.getElementById("roomCodeDisplay");
const hostNameInput = document.getElementById("hostName");
const hostNameDisplay = document.getElementById("hostNameDisplay");
const runnerNameInput = document.getElementById("runnerName");
const roomCodeInput = document.getElementById("roomCodeInput");
const manualHelp = document.getElementById("manualHelp");
const finishLoopButton = document.getElementById("finishLoop");
const undoPointButton = document.getElementById("undoPoint");
const clearManualButton = document.getElementById("clearManual");
const lockLoopButton = document.getElementById("lockLoop");
const startRaceButton = document.getElementById("startRace");
const raceDashboard = document.getElementById("raceDashboard");
const currentLoopNumberEl = document.getElementById("currentLoopNumber");
const loopTimeRemainingEl = document.getElementById("loopTimeRemaining");
const distanceRemainingEl = document.getElementById("distanceRemaining");
const participantStatusEl = document.getElementById("participantStatus");
const pauseTimeEl = document.getElementById("pauseTime");
const startDeadlineWarningEl = document.getElementById("startDeadlineWarning");
const nextLoopWarningEl = document.getElementById("nextLoopWarning");
const raceStatusEl = document.getElementById("raceStatus");
const participantCountEl = document.getElementById("participantCount");
const participantsListEl = document.getElementById("participantsList");
const totalCompletedLapsEl = document.getElementById("totalCompletedLaps");
const totalKilometersRunEl = document.getElementById("totalKilometersRun");
const activeRunnerCountEl = document.getElementById("activeRunnerCount");
const mapView = createMapView(document.getElementById("map"), loopLengthEl);

let watchId = null;
let currentGpsPosition = null;
let firstFix = true;
let loopVariant = 1;
let loopCoords = [];
let raceLoopLengthM = 0;
let manualCoords = [];
let manualDrawing = false;
let roomCode = null;
let startPosition = null;
let raceRole = null;
let raceLocked = false;
let hostName = "";
let participantName = "";
let participantId = null;
let participantLocation = null;
let participantState = "waiting";
let participantLoopNumber = 0;
let participantStartedLoopNumber = null;
let participantHasLeftBase = false;
let participantReadyToStartLoop = false;
let participantReturnedLoopNumber = null;
let participantCompletedLaps = 0;
let participantLastCompletedLoopNumber = null;
let participantJoinedAt = null;
let participantDnf = false;
let participantDnfLoopNumber = null;
let raceStartedAt = null;
let displayedLoopLockedAt = null;
let lastParticipantSyncAt = 0;
let roomParticipants = {};

function setStatus(message) {
  statusEl.textContent = message;
}

function getCurrentTime() {
  return Date.now() + serverTimeOffsetMs;
}

// Align start deadlines with the Realtime Database clock on every device.
subscribeToServerClock((offset) => {
  serverTimeOffsetMs = offset;
  renderRaceDashboard();
}, (error) => {
  setStatus(`Could not sync race clock: ${error.message}`);
});

function createParticipantId() {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getParticipantIdForRoom(code) {
  const storageKey = `backyardUltraParticipant:${code}`;
  try {
    const storedId = sessionStorage.getItem(storageKey);
    if (storedId) return storedId;
    const newId = createParticipantId();
    sessionStorage.setItem(storageKey, newId);
    return newId;
  } catch (error) {
    console.warn("Could not persist participant session for DNF tracking.", error);
    return createParticipantId();
  }
}

function resetParticipantRaceState() {
  participantState = "waiting";
  participantLoopNumber = 0;
  participantStartedLoopNumber = null;
  participantHasLeftBase = false;
  participantReadyToStartLoop = false;
  participantReturnedLoopNumber = null;
  participantCompletedLaps = 0;
  participantLastCompletedLoopNumber = null;
  participantDnf = false;
  participantDnfLoopNumber = null;
}

function setStartMarker(start) {
  mapView.setStartMarker(start);
}

function drawLoop(coords) {
  loopCoords = coords;
  raceLoopLengthM = mapView.drawLoop(coords);
  lockLoopButton.hidden = raceRole !== "host" || raceLocked;
}

function getRaceTiming(now = getCurrentTime()) {
  return calculateRaceTiming(raceStartedAt, now);
}

function getMissedLoopStartNumber(joinedAt, startedLoopNumber, timing, now) {
  return calculateMissedLoopStartNumber(
    joinedAt,
    startedLoopNumber,
    timing,
    now,
    raceStartedAt
  );
}

function getParticipantStateLabel(participant, isStale, timing, now) {
  return calculateParticipantStateLabel(
    participant,
    isStale,
    timing,
    now,
    raceStartedAt
  );
}

function getParticipantRaceStats(participant, timing, isDnf) {
  return calculateParticipantRaceStats(
    participant,
    timing,
    isDnf,
    raceLoopLengthM,
    loopCoords
  );
}

// Display fresh runner locations and shared totals while retaining DNF entries.
function renderParticipants(now = getCurrentTime()) {
  const timing = getRaceTiming(now);
  const entries = Object.entries(roomParticipants || {})
    .filter(([, participant]) => participant && (participant.name ||
      (Number.isFinite(participant.lat) && Number.isFinite(participant.lng))))
    .sort(([, a], [, b]) => (a.name || "").localeCompare(b.name || ""));
  const visibleMarkerIds = new Set();
  participantsListEl.replaceChildren();
  participantCountEl.textContent = `(${entries.length})`;
  let totalCompletedLaps = 0;
  let totalKilometersRun = 0;
  let activeRunnerCount = 0;

  if (entries.length === 0) {
    const emptyItem = document.createElement("li");
    emptyItem.textContent = "No runner locations shared yet.";
    participantsListEl.appendChild(emptyItem);
  }

  for (const [id, participant] of entries) {
    const hasLocation = Number.isFinite(participant.lat) &&
      Number.isFinite(participant.lng);
    const isStale = !participant.updatedAt ||
      now - participant.updatedAt > STALE_PARTICIPANT_MS;
    const stateLabel = getParticipantStateLabel(participant, isStale, timing, now);
    const isDnf = stateLabel.startsWith("DNF");
    const stats = getParticipantRaceStats(participant, timing, isDnf);
    totalCompletedLaps += stats.completedLaps;
    totalKilometersRun += stats.kilometersRun;
    if (!isDnf) activeRunnerCount += 1;

    const item = document.createElement("li");
    const name = document.createElement("span");
    const statsEl = document.createElement("span");
    const state = document.createElement("span");
    name.textContent = participant.name || "Runner";
    statsEl.className = "runner-stats";
    statsEl.textContent =
      `${stats.completedLaps} laps · ${stats.kilometersRun.toFixed(1)} km`;
    state.className = "runner-state";
    state.textContent = stateLabel;
    item.append(name, statsEl, state);
    participantsListEl.appendChild(item);

    if (id === participantId || isStale || !hasLocation || isDnf) continue;
    visibleMarkerIds.add(id);
    const tooltip = `${participant.name || "Runner"} · ${stateLabel}`;
    mapView.setParticipantMarker(id, [participant.lat, participant.lng], tooltip);
  }

  totalCompletedLapsEl.textContent = String(totalCompletedLaps);
  totalKilometersRunEl.textContent = `${totalKilometersRun.toFixed(1)} km`;
  activeRunnerCountEl.textContent = String(activeRunnerCount);

  mapView.removeParticipantMarkersExcept(visibleMarkerIds);
}

// DNF the local runner when the shared start grace period expires.
function markParticipantDnf(timing, now, dnfLoopNumber = timing.loopNumber) {
  if (!timing || participantDnf) return false;

  participantDnf = true;
  participantDnfLoopNumber = dnfLoopNumber;
  participantLoopNumber = timing.loopNumber;
  participantHasLeftBase = false;
  participantReadyToStartLoop = false;
  participantReturnedLoopNumber = null;
  participantState = "dnf";
  const participantUpdate = {
    name: participantName || "Runner",
    joinedAt: participantJoinedAt || now,
    state: "dnf",
    dnf: true,
    dnfAt: now,
    dnfLoopNumber,
    loopNumber: timing.loopNumber,
    startedLoopNumber: participantStartedLoopNumber,
    completedLaps: participantCompletedLaps,
    lastCompletedLoopNumber: participantLastCompletedLoopNumber,
    returnedLoopNumber: null,
    updatedAt: now
  };
  if (participantLocation) {
    participantUpdate.lat = participantLocation.latitude;
    participantUpdate.lng = participantLocation.longitude;
  }
  if (roomCode && raceRole) {
    roomRepository.updateParticipant(roomCode, participantId, participantUpdate)
      .catch((error) => {
        setStatus(`Could not save DNF status: ${error.message}`);
      });
  }
  if (watchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  setStatus(`DNF — you did not start Loop ${dnfLoopNumber} within 60 seconds.`);
  return true;
}

function renderRaceDashboard(now = getCurrentTime()) {
  if (raceDashboard.hidden) return;
  renderParticipants(now);

  const timing = getRaceTiming(now);
  if (!timing) {
    currentLoopNumberEl.textContent = "—";
    loopTimeRemainingEl.textContent = "—";
    distanceRemainingEl.textContent = "—";
    participantStatusEl.textContent = participantLocation ? "At base" : "Waiting";
    pauseTimeEl.hidden = true;
    startDeadlineWarningEl.hidden = true;
    nextLoopWarningEl.hidden = true;
    return;
  }

  const missedLoop = getMissedLoopStartNumber(
    participantJoinedAt,
    participantStartedLoopNumber,
    timing,
    now
  );
  if (missedLoop !== null) {
    markParticipantDnf(timing, now, missedLoop);
  }
  const isDnf = participantDnf;
  currentLoopNumberEl.textContent = String(timing.loopNumber);
  loopTimeRemainingEl.textContent = formatCountdown(timing.remainingMs);
  if (isDnf) {
    participantStatusEl.textContent = `DNF on Loop ${participantDnfLoopNumber}`;
  } else if (participantState === "on-loop") {
    participantStatusEl.textContent = "On loop";
  } else if (participantReturnedLoopNumber === timing.loopNumber) {
    participantStatusEl.textContent = "At base · paused";
  } else {
    participantStatusEl.textContent = participantLocation ? "At base" : "Waiting for GPS";
  }

  const hasStartedCurrentLoop = participantStartedLoopNumber === timing.loopNumber;
  const startDeadlineAt = timing.loopStartedAt + LOOP_START_GRACE_MS;
  startDeadlineWarningEl.hidden = isDnf || hasStartedCurrentLoop ||
    now >= startDeadlineAt;
  if (!startDeadlineWarningEl.hidden) {
    startDeadlineWarningEl.textContent =
      `Start Loop ${timing.loopNumber} within ${formatCountdown(startDeadlineAt - now)} or you will be DNF.`;
  }

  const isPaused = !isDnf &&
    participantReturnedLoopNumber === timing.loopNumber;
  pauseTimeEl.hidden = !isPaused;
  if (isPaused) {
    pauseTimeEl.textContent = `Pause time left: ${formatCountdown(timing.remainingMs)}`;
  }

  nextLoopWarningEl.hidden =
    isDnf || timing.remainingMs > 2 * 60 * 1000 || timing.remainingMs <= 0;
  if (!nextLoopWarningEl.hidden) {
    nextLoopWarningEl.textContent =
      `Next loop starts in ${formatCountdown(timing.remainingMs)}. Be ready at the base.`;
  }

  if (isDnf) {
    distanceRemainingEl.textContent = "DNF";
  } else if (participantLocation && loopCoords.length > 1) {
    const remaining = isPaused
      ? 0
      : calculateDistanceToBase(participantLocation, loopCoords);
    distanceRemainingEl.textContent = remaining === null
      ? "—"
      : `${(remaining / 1000).toFixed(2)} km`;
  } else {
    distanceRemainingEl.textContent = "—";
  }

  const nextStartTime = new Date(timing.nextLoopAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
  raceStatusEl.textContent = isDnf
    ? `DNF — missed the Loop ${participantDnfLoopNumber} start window.`
    : `Loop ${timing.loopNumber} underway. Next start at ${nextStartTime}.`;
}

// Detect loop starts, returns to base, and publish throttled location updates.
function updateParticipantLocation(coords, forceSync = false) {
  if (participantDnf) {
    renderRaceDashboard();
    return;
  }
  currentGpsPosition = coords;
  participantLocation = { latitude: coords.latitude, longitude: coords.longitude };
  const previousState = participantState;
  const timing = getRaceTiming();
  const now = getCurrentTime();
  const missedLoop = getMissedLoopStartNumber(
    participantJoinedAt,
    participantStartedLoopNumber,
    timing,
    now
  );
  if (missedLoop !== null) {
    markParticipantDnf(timing, now, missedLoop);
    renderRaceDashboard(now);
    return;
  }

  if (!timing || !startPosition) {
    participantState = "waiting";
  } else {
    if (participantLoopNumber !== timing.loopNumber) {
      const previousLoopNumber = participantLoopNumber;
      participantReadyToStartLoop = participantState === "at-base" ||
        participantReturnedLoopNumber === previousLoopNumber;
      participantLoopNumber = timing.loopNumber;
      participantHasLeftBase = false;
      participantReturnedLoopNumber = null;
    }
    const distanceFromBase = calculateLoopLengthM([
      [startPosition.lng, startPosition.lat],
      [coords.longitude, coords.latitude]
    ]);
    if (distanceFromBase <= BASE_RADIUS_M) {
      if (participantStartedLoopNumber !== timing.loopNumber) {
        participantReadyToStartLoop = true;
      }
      if (participantHasLeftBase && participantReturnedLoopNumber !== timing.loopNumber) {
        participantReturnedLoopNumber = timing.loopNumber;
        if (participantLastCompletedLoopNumber !== timing.loopNumber) {
          participantCompletedLaps += 1;
          participantLastCompletedLoopNumber = timing.loopNumber;
        }
      }
      participantState = "at-base";
    } else {
      if (participantStartedLoopNumber !== timing.loopNumber &&
          participantReadyToStartLoop &&
          now < timing.loopStartedAt + LOOP_START_GRACE_MS) {
        participantStartedLoopNumber = timing.loopNumber;
        participantReadyToStartLoop = false;
      }
      if (participantStartedLoopNumber === timing.loopNumber) {
        participantHasLeftBase = true;
      }
      participantState = "on-loop";
    }
  }

  const stateChanged = previousState !== participantState;
  if (roomCode && raceRole && participantName &&
      (forceSync || stateChanged || now - lastParticipantSyncAt >= LOCATION_SYNC_INTERVAL_MS)) {
    lastParticipantSyncAt = now;
    roomRepository.updateParticipant(roomCode, participantId, {
      name: participantName,
      joinedAt: participantJoinedAt || now,
      lat: coords.latitude,
      lng: coords.longitude,
      state: participantState,
      dnf: false,
      loopNumber: participantLoopNumber,
      startedLoopNumber: participantStartedLoopNumber,
      completedLaps: participantCompletedLaps,
      lastCompletedLoopNumber: participantLastCompletedLoopNumber,
      returnedLoopNumber: participantReturnedLoopNumber,
      updatedAt: now
    }).catch((error) => {
      setStatus(`Could not share runner location: ${error.message}`);
    });
  }

  renderRaceDashboard(now);
}

function startGpsTracking() {
  if (participantDnf) return;
  if (!navigator.geolocation) {
    setStatus("Geolocation is not supported by this browser.");
    return;
  }
  if (watchId !== null) return;

  if (!raceRole) {
    setStatus("Waiting for your location…");
  }
  watchId = navigator.geolocation.watchPosition(
    (position) => {
      if (participantDnf) return;
      const { latitude, longitude, accuracy } = position.coords;
      if (!raceRole) {
        setStatus(
          `Lat: ${latitude.toFixed(5)}, Lng: ${longitude.toFixed(5)}, Accuracy: ${accuracy.toFixed(0)} m`
        );
      }

      const latlng = [latitude, longitude];
      mapView.setGpsPosition(latlng, participantName || "You");

      if (firstFix) {
        if (!mapView.hasLoop() && !mapView.hasStartMarker()) {
          mapView.setView(latlng, 17);
        }
        firstFix = false;
      } else if (!raceRole) {
        mapView.panTo(latlng);
      }

      if (roomCode && raceRole) {
        updateParticipantLocation(position.coords);
      } else {
        currentGpsPosition = position.coords;
      }
    },
    (error) => {
      watchId = null;
      setStatus(`Unable to share your location: ${error.message}`);
    },
    { enableHighAccuracy: true }
  );
}

function getCurrentPositionOnce() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      (error) => reject(new Error(`Unable to get your location: ${error.message}`)),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}

async function getHostStartPosition() {
  if (currentGpsPosition) {
    return {
      lat: currentGpsPosition.latitude,
      lng: currentGpsPosition.longitude
    };
  }
  setStatus("Getting your GPS position for the race start…");
  const position = await getCurrentPositionOnce();
  currentGpsPosition = position.coords;
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude
  };
}

// Claim a random room atomically so concurrent hosts cannot reuse its code.
async function createRace() {
  if (raceRole) {
    setStatus("This page is already hosting or joined to a race.");
    return;
  }
  createRaceButton.disabled = true;
  createRaceButton.textContent = "Creating…";
  setStatus("Preparing your race...");
  try {
    hostName = hostNameInput.value.trim();
    startPosition = await getHostStartPosition();

    setStatus("Checking for an available room code...");
    const createdCode = await roomRepository.create(startPosition);
    participantId = getParticipantIdForRoom(createdCode);

    // A pre-race loop used the map center, so discard it when the GPS base is set.
    if (mapView.hasLoop()) {
      mapView.clearLoop();
      loopCoords = [];
      raceLoopLengthM = 0;
    }
    roomCode = createdCode;
    raceRole = "host";
    participantName = hostName || "Host";
    participantJoinedAt = getCurrentTime();
    resetParticipantRaceState();
    roomRepository.subscribeParticipants(roomCode, (snapshot) => {
      roomParticipants = snapshot.val() || {};
      renderRaceDashboard();
    }, (error) => {
      setStatus(`Could not listen for runner locations: ${error.message}`);
    });
    hostRoomInfo.hidden = false;
    hostLoopControls.hidden = false;
    runnerPanel.hidden = true;
    roomCodeDisplay.textContent = roomCode;
    hostNameDisplay.textContent = hostName ? `Host: ${hostName}` : "";
    setStartMarker(startPosition);
    mapView.setView([startPosition.lat, startPosition.lng], 17);
    setStatus(`Race ${roomCode} created. Draw or generate a loop, then lock it.`);
  } catch (error) {
    setStatus(`Could not create race: ${error.message}`);
  } finally {
    createRaceButton.disabled = false;
    createRaceButton.textContent = "Create race";
  }
}

function stopManualDrawing() {
  manualDrawing = false;
  mapView.setDrawingMode(false);
  finishLoopButton.hidden = true;
  undoPointButton.hidden = true;
  clearManualButton.hidden = true;
  manualHelp.hidden = true;
  document.getElementById("drawManual").textContent = "Draw loop manually";
  mapView.clearManualLine();
  manualCoords = [];
}

function updateManualLine() {
  mapView.drawManualLine(manualCoords);
  undoPointButton.disabled = manualCoords.length <= 1;
}

// Manual routes begin at the GPS base; map clicks add intermediate route points.
function startManualDrawing() {
  if (raceRole !== "host" || raceLocked || !startPosition) return;
  if (manualDrawing) {
    stopManualDrawing();
    setStatus("Manual loop drawing cancelled.");
    return;
  }
  if (mapView.hasLoop()) {
    mapView.clearLoop();
    loopCoords = [];
    raceLoopLengthM = 0;
    lockLoopButton.hidden = true;
  }
  manualCoords = [[startPosition.lng, startPosition.lat]];
  manualDrawing = true;
  finishLoopButton.hidden = false;
  undoPointButton.hidden = false;
  clearManualButton.hidden = false;
  manualHelp.hidden = false;
  document.getElementById("drawManual").textContent = "Cancel drawing";
  mapView.setDrawingMode(true);
  updateManualLine();
  setStatus("Manual drawing started at the race base. Tap the map to add route points.");
}

function finishManualLoop() {
  if (!manualDrawing) return;
  try {
    const closedCoords = closedLoopFrom(
      [...manualCoords, [startPosition.lng, startPosition.lat]],
      startPosition
    );
    stopManualDrawing();
    drawLoop(closedCoords);
    setStatus("Loop finished. Review it, then lock the loop for runners.");
  } catch (error) {
    setStatus(error.message);
  }
}

async function generateHostLoop() {
  if (raceRole === "runner" || raceLocked) return;
  const variant = loopVariant;
  loopVariant += 1;
  const loopStart = startPosition || mapView.getCenter();
  if (raceRole === "host") {
    stopManualDrawing();
  }
  generateLoopButton.disabled = true;
  setStatus("Generating loop…");
  try {
    const result = await generateLoop(loopStart.lat, loopStart.lng, variant);
    drawLoop(result.coords);
    raceLoopLengthM = result.distance;
    setStatus(`Loop generated: ${(result.distance / 1000).toFixed(2)} km. Click again for another variant.`);
  } catch (error) {
    setStatus(`Could not generate loop: ${error.message}. Try again or use 'Draw loop manually'.`);
  } finally {
    generateLoopButton.disabled = false;
  }
}

// Persist the reviewed loop and publish it to runners by setting the room ready.
async function lockLoop() {
  if (raceRole !== "host" || raceLocked || loopCoords.length < 3) {
    setStatus("Create a loop before locking it.");
    return;
  }
  lockLoopButton.disabled = true;
  try {
    const lengthM = raceLoopLengthM;
    const lockedAt = Date.now();
    await roomRepository.lockLoop(roomCode, {
      coords: loopCoords,
      lengthM,
      lockedAt
    });
    raceLocked = true;
    displayedLoopLockedAt = lockedAt;
    generateLoopButton.hidden = true;
    document.getElementById("drawManual").hidden = true;
    lockLoopButton.hidden = true;
    startRaceButton.hidden = false;
    raceDashboard.hidden = false;
    raceStatusEl.textContent = "Loop locked. Waiting for the host to start the race.";
    renderRaceDashboard();
    setStatus(`Loop locked for room ${roomCode}. Runners can now join.`);
  } catch (error) {
    setStatus(`Could not lock loop: ${error.message}`);
  } finally {
    lockLoopButton.disabled = false;
  }
}

// Store one shared start timestamp so every participant sees the same hourly schedule.
async function startRace() {
  if (raceRole !== "host" || !raceLocked || raceStartedAt) return;
  startRaceButton.disabled = true;
  try {
    const raceStartedAtValue = await roomRepository.startRace(roomCode, getCurrentTime());
    raceStartedAt = raceStartedAtValue;
    raceDashboard.hidden = false;
    startRaceButton.hidden = true;
    resetParticipantRaceState();
    setStatus(`Race started. Loop 1 begins now; the next start is in 60 minutes.`);
    startGpsTracking();
    if (currentGpsPosition) {
      updateParticipantLocation(currentGpsPosition, true);
    }
    renderRaceDashboard();
  } catch (error) {
    setStatus(`Could not start race: ${error.message}`);
  } finally {
    startRaceButton.disabled = false;
  }
}

function displayLockedRoomLoop(room) {
  raceLocked = true;
  raceDashboard.hidden = false;
  startRaceButton.hidden = true;
  if (displayedLoopLockedAt === room.loop.lockedAt) return;
  displayedLoopLockedAt = room.loop.lockedAt;
  drawLoop(room.loop.coords);
}

// Subscribe after confirming the room exists; runners only display the host's loop.
async function joinRace() {
  if (raceRole) {
    setStatus("This page is already hosting or joined to a race.");
    return;
  }
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z]{4}$/.test(code)) {
    setStatus("Enter a valid 4-letter room code.");
    return;
  }
  const name = runnerNameInput.value.trim();
  if (!name) {
    setStatus("Enter your name to join the race.");
    runnerNameInput.focus();
    return;
  }

  joinRaceButton.disabled = true;
  setStatus(`Looking up room ${code}…`);
  try {
    participantId = getParticipantIdForRoom(code);
    const snapshot = await roomRepository.read(code);
    if (!snapshot.exists()) {
      throw new Error(`Room ${code} was not found.`);
    }
    const existingParticipant = snapshot.val().participants?.[participantId] || null;

    raceRole = "runner";
    roomCode = code;
    participantName = name;
    resetParticipantRaceState();
    participantJoinedAt = existingParticipant?.joinedAt || getCurrentTime();
    participantLoopNumber = existingParticipant?.loopNumber || 0;
    participantStartedLoopNumber = existingParticipant?.startedLoopNumber ?? null;
    participantHasLeftBase = existingParticipant?.state === "on-loop" &&
      existingParticipant.startedLoopNumber === existingParticipant.loopNumber;
    participantReadyToStartLoop = existingParticipant?.state === "at-base";
    participantReturnedLoopNumber = existingParticipant?.returnedLoopNumber ?? null;
    participantCompletedLaps = Number.isFinite(existingParticipant?.completedLaps)
      ? Math.max(0, Math.floor(existingParticipant.completedLaps))
      : 0;
    participantLastCompletedLoopNumber =
      existingParticipant?.lastCompletedLoopNumber ?? null;
    participantDnf = existingParticipant?.dnf === true ||
      existingParticipant?.state === "dnf";
    participantDnfLoopNumber = existingParticipant?.dnfLoopNumber ?? null;
    participantState = existingParticipant?.state || "waiting";
    hostPanel.hidden = true;
    setStatus(`Joined room ${code}. Waiting for the host to lock the loop...`);
    roomRepository.subscribe(code, (roomSnapshot) => {
      const room = roomSnapshot.val();
      if (!room || !room.start) {
        setStatus(`Room ${code} no longer has a start position.`);
        return;
      }
      startPosition = room.start;
      setStartMarker(startPosition);
      roomParticipants = room.participants || {};
      const hasLockedLoop = room.loop && Array.isArray(room.loop.coords);
      if (!hasLockedLoop || (room.status !== "ready" && room.status !== "running")) {
        renderParticipants();
        setStatus("Waiting for host to lock the loop...");
        renderRaceDashboard();
        return;
      }

      displayLockedRoomLoop(room);
      if (room.status === "ready") {
        raceStatusEl.textContent = "Loop locked. Waiting for the host to start the race.";
        setStatus(`Joined room ${code}. The locked loop is ready; waiting for the host to start.`);
      } else if (raceStartedAt !== room.raceStartedAt) {
        raceStartedAt = room.raceStartedAt;
        if (!participantDnf) {
          const timing = getRaceTiming();
          participantLoopNumber = timing ? timing.loopNumber : 0;
          participantHasLeftBase = participantStartedLoopNumber === participantLoopNumber &&
            participantState === "on-loop";
          participantReadyToStartLoop = participantState === "at-base" &&
            participantStartedLoopNumber !== participantLoopNumber;
          participantReturnedLoopNumber =
            existingParticipant?.returnedLoopNumber === participantLoopNumber
              ? participantLoopNumber
              : null;
        }
        startGpsTracking();
        setStatus(`Race ${code} is underway.`);
      }
      renderRaceDashboard();
    }, (error) => {
      setStatus(`Could not listen for room updates: ${error.message}`);
    });
    startGpsTracking();
    if (currentGpsPosition) {
      updateParticipantLocation(currentGpsPosition, true);
    }
  } catch (error) {
    setStatus(`Could not join race: ${error.message}`);
  } finally {
    joinRaceButton.disabled = false;
  }
}

createRaceButton.addEventListener("click", createRace);
startRaceButton.addEventListener("click", startRace);
generateLoopButton.addEventListener("click", generateHostLoop);
document.getElementById("drawManual").addEventListener("click", startManualDrawing);
finishLoopButton.addEventListener("click", finishManualLoop);
undoPointButton.addEventListener("click", () => {
  if (manualDrawing && manualCoords.length > 1) {
    manualCoords.pop();
    updateManualLine();
  }
});
clearManualButton.addEventListener("click", () => {
  if (manualDrawing) {
    manualCoords = [[startPosition.lng, startPosition.lat]];
    updateManualLine();
    setStatus("Manual route points cleared. The race start remains included.");
  }
});
lockLoopButton.addEventListener("click", lockLoop);
joinRaceButton.addEventListener("click", joinRace);
roomCodeInput.addEventListener("input", () => {
  roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
});

// Only map clicks made during host drawing are added to the draft route.
mapView.onClick(({ latlng }) => {
  if (!manualDrawing || raceRole !== "host" || raceLocked) return;
  manualCoords.push([latlng.lng, latlng.lat]);
  updateManualLine();
  setStatus(`${manualCoords.length - 1} route point(s) added. Finish the loop when ready.`);
});

// Refresh countdowns locally while GPS and Firebase provide position updates.
startButton.addEventListener("click", startGpsTracking);
window.setInterval(() => {
  if (raceRole && roomCode && currentGpsPosition) {
    updateParticipantLocation(currentGpsPosition);
  } else {
    renderRaceDashboard();
  }
}, 1000);
