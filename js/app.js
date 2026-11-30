import {
  BASE_RADIUS_M,
  LOOP_LENGTH_M,
  LOOP_START_GRACE_MS,
  LOCATION_SYNC_INTERVAL_MS,
  STALE_PARTICIPANT_MS
} from "./config.js";
import { auth, ensureSignedIn, subscribeToServerClock } from "./firebaseClient.js";
import { roomRepository } from "./roomRepository.js";
import {
  calculateDistanceToBase,
  calculateLoopLengthM,
  closedLoopFrom,
  formatCountdown,
  fitLoopToLength,
  getLoopTurnDirections,
  getMissedLoopStartNumber as calculateMissedLoopStartNumber,
  getParticipantRaceStats as calculateParticipantRaceStats,
  getParticipantStateLabel as calculateParticipantStateLabel,
  getRaceTiming as calculateRaceTiming
} from "./raceLogic.js";
import { generateLoop } from "./routeService.js";
import { getLoopElevationGain } from "./elevationService.js";
import { createMapView } from "./mapView.js";

let serverTimeOffsetMs = 0;

const statusEl = document.getElementById("status");
const loopLengthEl = document.getElementById("loopLength");
const elevationGainEl = document.getElementById("elevationGain");
const startButton = document.getElementById("startTracking");
const generateLoopButton = document.getElementById("generateLoop");
const createRaceButton = document.getElementById("createRace");
const chooseStartPointButton = document.getElementById("chooseStartPoint");
const selectedStartPointEl = document.getElementById("selectedStartPoint");
const joinRaceButton = document.getElementById("joinRace");
const roleSelector = document.getElementById("roleSelector");
const chooseHostButton = document.getElementById("chooseHost");
const chooseParticipantButton = document.getElementById("chooseParticipant");
const changeRoleButton = document.getElementById("changeRole");
const mapPanel = document.getElementById("mapPanel");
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
const navigationGuidance = document.getElementById("navigationGuidance");
const navigationInstruction = document.getElementById("navigationInstruction");
const navigationDistance = document.getElementById("navigationDistance");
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
let loopDirections = [];
let loopElevationGainM = null;
let loopElevationPromise = Promise.resolve(null);
let elevationRequestId = 0;
let manualCoords = [];
let manualDrawing = false;
let selectingStartPoint = false;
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

function renderNavigationGuidance() {
  const shouldShow = raceRole === "runner" &&
    participantState === "on-loop" &&
    !participantDnf &&
    participantLocation &&
    loopCoords.length > 1;
  navigationGuidance.hidden = !shouldShow;
  if (!shouldShow) return;

  const remainingM = calculateDistanceToBase(participantLocation, loopCoords);
  if (!Number.isFinite(remainingM)) {
    navigationInstruction.textContent = "Follow the highlighted route";
    navigationDistance.textContent = "";
    return;
  }
  const progressM = Math.max(0, LOOP_LENGTH_M - remainingM);
  const nextDirection = loopDirections.find(
    (direction) => direction.distanceAlongRouteM > progressM + 15
  );
  if (nextDirection) {
    navigationInstruction.textContent = nextDirection.text;
    navigationDistance.textContent =
      `In ${Math.round(nextDirection.distanceAlongRouteM - progressM)} m`;
  } else {
    navigationInstruction.textContent = "Follow the highlighted route to the base";
    navigationDistance.textContent = `${(remainingM / 1000).toFixed(2)} km to base`;
  }
}

function chooseHostRole() {
  roleSelector.hidden = true;
  hostPanel.hidden = false;
  runnerPanel.hidden = true;
  mapPanel.hidden = false;
  mapView.invalidateSize();
  changeRoleButton.hidden = false;
  startButton.hidden = false;
  setStatus("Host mode selected. Create a race when ready.");
}

function chooseParticipantRole() {
  roleSelector.hidden = true;
  hostPanel.hidden = true;
  runnerPanel.hidden = false;
  mapPanel.hidden = false;
  mapView.invalidateSize();
  changeRoleButton.hidden = false;
  startButton.hidden = false;
  setStatus("Participant mode selected. Enter a room code.");
}

function changeRole() {
  if (roomCode) {
    stopRoleSubscriptions();
  }
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  manualDrawing = false;
  selectingStartPoint = false;
  mapView.setDrawingMode(false);
  raceRole = null;
  roomCode = null;
  startPosition = null;
  createRaceButton.disabled = true;
  chooseStartPointButton.hidden = false;
  chooseStartPointButton.textContent = "Choose start on map";
  selectedStartPointEl.textContent =
    "No start point selected. Choose a point on the map before creating the race.";
  raceLocked = false;
  raceStartedAt = null;
  roomParticipants = {};
  participantName = "";
  participantId = null;
  participantLocation = null;
  loopCoords = [];
  raceLoopLengthM = 0;
  loopDirections = [];
  clearLoopElevation();
  mapView.clearRaceOverlays();
  roleSelector.hidden = false;
  hostPanel.hidden = true;
  runnerPanel.hidden = true;
  raceDashboard.hidden = true;
  mapPanel.hidden = true;
  hostRoomInfo.hidden = true;
  hostLoopControls.hidden = true;
  changeRoleButton.hidden = true;
  startButton.hidden = true;
  generateLoopButton.hidden = false;
  lockLoopButton.hidden = true;
  startRaceButton.hidden = true;
  setStatus("Choose how you are participating.");
}

function stopRoleSubscriptions() {
  if (roomCode) roomRepository.unsubscribe(roomCode);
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

function getParticipantId() {
  // Use the Firebase UID as the participant key so database rules can enforce ownership.
  return auth.currentUser?.uid || null;
}

function normalizeDisplayName(value) {
  const normalized = String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/[\u0000-\u001F\u007F]/gu, "")
    .replace(/\s+/gu, " ");
  if (!normalized) return "";
  if (!/^[\p{L}\p{M}\p{N} ._'’-]+$/u.test(normalized)) {
    throw new Error("Names may contain only letters, numbers, spaces, and . - _ ' characters.");
  }
  if (normalized.length > 40) {
    throw new Error("Names must be 40 characters or fewer.");
  }
  return normalized;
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

function drawLoop(coords, knownElevationGainM = null, directions = []) {
  loopCoords = fitLoopToLength(coords, LOOP_LENGTH_M);
  loopDirections = Array.isArray(directions) && directions.length > 0
    ? directions
    : getLoopTurnDirections(loopCoords);
  mapView.drawLoop(loopCoords);
  raceLoopLengthM = LOOP_LENGTH_M;
  const requestId = ++elevationRequestId;
  elevationGainEl.title = "";
  if (Number.isFinite(knownElevationGainM)) {
    loopElevationGainM = Math.round(knownElevationGainM);
    elevationGainEl.textContent = `Estimated elevation gain: +${loopElevationGainM} m`;
    loopElevationPromise = Promise.resolve(loopElevationGainM);
  } else {
    loopElevationGainM = null;
    elevationGainEl.textContent = "Estimating elevation gain…";
    loopElevationPromise = getLoopElevationGain(loopCoords)
      .then((gain) => {
        // Ignore an older lookup if the host has since drawn another loop.
        if (requestId !== elevationRequestId) return null;
        loopElevationGainM = gain;
        elevationGainEl.textContent = `Estimated elevation gain: +${gain} m`;
        return gain;
      })
      .catch((error) => {
        if (requestId === elevationRequestId) {
          loopElevationGainM = null;
          elevationGainEl.textContent = "Elevation estimate unavailable";
          elevationGainEl.title = error.message;
        }
        return null;
      });
  }
  lockLoopButton.hidden = raceRole !== "host" || raceLocked;
}

function clearLoopElevation() {
  elevationRequestId += 1;
  loopElevationGainM = null;
  loopElevationPromise = Promise.resolve(null);
  elevationGainEl.textContent = "";
  elevationGainEl.title = "";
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
  renderNavigationGuidance();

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

  if (raceRole === "runner" && participantState === "on-loop") {
    mapView.panTo([coords.latitude, coords.longitude]);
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

// Claim a random room atomically so concurrent hosts cannot reuse its code.
async function createRace() {
  if (raceRole) {
    setStatus("This page is already hosting or joined to a race.");
    return;
  }
  if (!startPosition) {
    setStatus("Choose the race starting point on the map first.");
    chooseStartPointButton.focus();
    return;
  }
  createRaceButton.disabled = true;
  createRaceButton.textContent = "Creating…";
  setStatus("Preparing your race...");
  try {
    await ensureSignedIn();
    try {
      hostName = normalizeDisplayName(hostNameInput.value);
    } catch (error) {
      setStatus(error.message);
      hostNameInput.focus();
      return;
    }
    setStatus("Checking for an available room code...");
    const createdCode = await roomRepository.create(startPosition);
    participantId = getParticipantId();

    // A pre-race loop may have been drawn before the start point was selected.
    if (mapView.hasLoop()) {
      mapView.clearLoop();
      loopCoords = [];
      raceLoopLengthM = 0;
      loopDirections = [];
      clearLoopElevation();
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
    chooseStartPointButton.hidden = true;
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

function chooseStartPoint() {
  if (raceRole || hostPanel.hidden) return;
  selectingStartPoint = !selectingStartPoint;
  mapView.setDrawingMode(selectingStartPoint);
  chooseStartPointButton.textContent = selectingStartPoint
    ? "Tap map to set start"
    : "Choose start on map";
  setStatus(selectingStartPoint
    ? "Tap the map where the race should start."
    : "Start point selection cancelled.");
}

function setSelectedStartPoint(latlng) {
  startPosition = { lat: latlng.lat, lng: latlng.lng };
  selectingStartPoint = false;
  mapView.setDrawingMode(false);
  mapView.setStartMarker(startPosition);
  createRaceButton.disabled = false;
  chooseStartPointButton.textContent = "Choose a different start";
  selectedStartPointEl.textContent =
    `Start point: ${startPosition.lat.toFixed(5)}, ${startPosition.lng.toFixed(5)}`;
  if (mapView.hasLoop()) {
    mapView.clearLoop();
    loopCoords = [];
    raceLoopLengthM = 0;
    loopDirections = [];
    clearLoopElevation();
  }
  setStatus("Starting point selected. Create the race when ready.");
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
    loopDirections = [];
    clearLoopElevation();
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
  if (!startPosition) {
    setStatus("Choose the race starting point on the map before generating a loop.");
    chooseStartPointButton.focus();
    return;
  }
  const variant = loopVariant;
  loopVariant += 1;
  const loopStart = startPosition;
  if (raceRole === "host") {
    stopManualDrawing();
  }
  generateLoopButton.disabled = true;
  setStatus("Generating loop…");
  try {
    const result = await generateLoop(loopStart.lat, loopStart.lng, variant);
    drawLoop(result.coords, null, result.directions);
    setStatus(`Loop generated: ${(LOOP_LENGTH_M / 1000).toFixed(2)} km exactly. Click again for another variant.`);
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
    const elevationGainM = await loopElevationPromise;
    const lockedAt = Date.now();
    const loop = {
      coords: loopCoords,
      lengthM,
      lockedAt,
      directions: loopDirections
    };
    if (Number.isFinite(elevationGainM)) {
      loop.elevationGainM = elevationGainM;
    }
    await roomRepository.lockLoop(roomCode, loop);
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
  drawLoop(room.loop.coords, room.loop.elevationGainM, room.loop.directions);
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
  let name;
  try {
    name = normalizeDisplayName(runnerNameInput.value);
  } catch (error) {
    setStatus(error.message);
    runnerNameInput.focus();
    return;
  }
  if (!name) {
    setStatus("Enter your name to join the race.");
    runnerNameInput.focus();
    return;
  }

  joinRaceButton.disabled = true;
  setStatus(`Looking up room ${code}…`);
  try {
    await ensureSignedIn();
    participantId = getParticipantId();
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
chooseStartPointButton.addEventListener("click", chooseStartPoint);
chooseHostButton.addEventListener("click", chooseHostRole);
chooseParticipantButton.addEventListener("click", chooseParticipantRole);
changeRoleButton.addEventListener("click", changeRole);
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
  if (selectingStartPoint && !raceRole) {
    setSelectedStartPoint(latlng);
    return;
  }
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
