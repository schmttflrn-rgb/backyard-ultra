import { LOOP_DURATION_MS, LOOP_START_GRACE_MS } from "./config.js";

export function calculateLoopLengthM(coords) {
  const earthRadiusM = 6371000;
  let total = 0;
  for (let i = 1; i < coords.length; i += 1) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    const toRadians = (degrees) => degrees * Math.PI / 180;
    const latDelta = toRadians(lat2 - lat1);
    const lngDelta = toRadians(lng2 - lng1);
    const a = Math.min(1, Math.sin(latDelta / 2) ** 2 +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
      Math.sin(lngDelta / 2) ** 2);
    total += 2 * earthRadiusM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return total;
}

function getBearingDegrees(start, end) {
  const toRadians = (degrees) => degrees * Math.PI / 180;
  const latitude1 = toRadians(start[1]);
  const latitude2 = toRadians(end[1]);
  const longitudeDelta = toRadians(end[0] - start[0]);
  const y = Math.sin(longitudeDelta) * Math.cos(latitude2);
  const x = Math.cos(latitude1) * Math.sin(latitude2) -
    Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(longitudeDelta);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// Build basic turn cues for manually drawn routes that have no router instructions.
export function getLoopTurnDirections(coords) {
  if (!Array.isArray(coords) || coords.length < 3) return [];
  const directions = [];
  let distanceAlongRouteM = 0;

  for (let index = 1; index < coords.length - 1; index += 1) {
    distanceAlongRouteM +=
      calculateLoopLengthM([coords[index - 1], coords[index]]);
    const incomingBearing = getBearingDegrees(coords[index - 1], coords[index]);
    const outgoingBearing = getBearingDegrees(coords[index], coords[index + 1]);
    const turn = ((outgoingBearing - incomingBearing + 540) % 360) - 180;
    const turnMagnitude = Math.abs(turn);

    if (turnMagnitude >= 35 && turnMagnitude < 150) {
      directions.push({
        text: `Turn ${turn < 0 ? "left" : "right"}`,
        distanceAlongRouteM
      });
    } else if (turnMagnitude >= 150) {
      directions.push({ text: "Make a U-turn", distanceAlongRouteM });
    }
  }

  return directions;
}

// Normalize generated and manually drawn routes to start and end at the base.
export function closedLoopFrom(coords, start) {
  const closed = coords.map(([lng, lat]) => [lng, lat]);
  if (closed.length === 0) {
    throw new Error("The loop has no route points.");
  }
  closed[0] = [start.lng, start.lat];
  const lastPoint = closed[closed.length - 1];
  if (lastPoint[0] !== start.lng || lastPoint[1] !== start.lat) {
    closed.push([start.lng, start.lat]);
  }
  if (closed.length < 3) {
    throw new Error("Add at least one route point before finishing the loop.");
  }
  return closed;
}

// Scale around the base so loop geometry measures the exact target distance.
// This can move points slightly off the underlying mapped paths.
export function fitLoopToLength(coords, targetM) {
  if (!Number.isFinite(targetM) || targetM <= 0) {
    throw new Error("The target loop length must be a positive distance.");
  }
  if (coords.length < 3 ||
      coords.some((point) => !Array.isArray(point) ||
        point.length < 2 ||
        !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1]))) {
    throw new Error("The route has invalid coordinates.");
  }

  const start = coords[0];
  const closed = closedLoopFrom(coords, { lng: start[0], lat: start[1] });
  const scaledCoordinates = (scale) => closed.map(([lng, lat], index) => {
    if (index === 0 || index === closed.length - 1) {
      return [start[0], start[1]];
    }
    return [
      start[0] + (lng - start[0]) * scale,
      start[1] + (lat - start[1]) * scale
    ];
  });
  const initialLength = calculateLoopLengthM(closed);
  if (!Number.isFinite(initialLength) || initialLength <= 0) {
    throw new Error("The route has no measurable length.");
  }

  let low = 0;
  let high = 1;
  if (initialLength < targetM) {
    low = 1;
    high = 2;
    while (calculateLoopLengthM(scaledCoordinates(high)) < targetM && high < 1024) {
      high *= 2;
    }
    if (calculateLoopLengthM(scaledCoordinates(high)) < targetM) {
      throw new Error("Could not adjust the route to the target length.");
    }
  }

  let bestCoordinates = closed;
  let bestDifference = Math.abs(initialLength - targetM);
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const scale = (low + high) / 2;
    const candidate = scaledCoordinates(scale);
    const length = calculateLoopLengthM(candidate);
    const difference = Math.abs(length - targetM);
    if (difference < bestDifference) {
      bestCoordinates = candidate;
      bestDifference = difference;
    }
    if (difference <= 1e-7) break;
    if (length < targetM) {
      low = scale;
    } else {
      high = scale;
    }
  }
  return bestCoordinates;
}

export function getRaceTiming(raceStartedAt, now) {
  if (!raceStartedAt) return null;
  const elapsed = Math.max(0, now - raceStartedAt);
  const loopNumber = Math.floor(elapsed / LOOP_DURATION_MS) + 1;
  const loopStartedAt = raceStartedAt + (loopNumber - 1) * LOOP_DURATION_MS;
  const nextLoopAt = raceStartedAt + loopNumber * LOOP_DURATION_MS;
  return { loopNumber, loopStartedAt, nextLoopAt, remainingMs: nextLoopAt - now };
}

export function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function getRequiredLoopStartNumber(joinedAt, startedLoopNumber, raceStartedAt) {
  if (!Number.isFinite(joinedAt) || !raceStartedAt) return null;
  const elapsedAtJoin = Math.max(0, joinedAt - raceStartedAt);
  const loopAtJoin = Math.floor(elapsedAtJoin / LOOP_DURATION_MS) + 1;
  const loopAtJoinStartedAt = raceStartedAt + (loopAtJoin - 1) * LOOP_DURATION_MS;
  const firstEligibleLoop = joinedAt >= loopAtJoinStartedAt + LOOP_START_GRACE_MS
    ? loopAtJoin + 1
    : loopAtJoin;
  const lastStartedLoop = Number.isFinite(startedLoopNumber)
    ? startedLoopNumber
    : firstEligibleLoop - 1;
  return Math.max(firstEligibleLoop, lastStartedLoop + 1);
}

export function getMissedLoopStartNumber(
  joinedAt,
  startedLoopNumber,
  timing,
  now,
  raceStartedAt
) {
  const requiredLoop = getRequiredLoopStartNumber(
    joinedAt,
    startedLoopNumber,
    raceStartedAt
  );
  if (requiredLoop === null || !timing) return null;
  if (timing.loopNumber > requiredLoop) return requiredLoop;
  if (timing.loopNumber === requiredLoop &&
      now >= timing.loopStartedAt + LOOP_START_GRACE_MS) {
    return requiredLoop;
  }
  return null;
}

// Estimate the remaining route distance by projecting onto its nearest segment.
export function calculateDistanceToBase(position, coords) {
  if (!position || coords.length < 2) return null;

  const metersPerDegree = 111320;
  const userLat = position.latitude;
  const userLng = position.longitude;
  let totalDistance = 0;
  let closestDistanceSquared = Infinity;
  let progressAtClosestPoint = 0;

  for (let i = 1; i < coords.length; i += 1) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    const meanLatitude = ((lat1 + lat2 + userLat) / 3) * Math.PI / 180;
    const metersPerLongitudeDegree =
      metersPerDegree * Math.max(0.000001, Math.abs(Math.cos(meanLatitude)));
    const x1 = (lng1 - userLng) * metersPerLongitudeDegree;
    const y1 = (lat1 - userLat) * metersPerDegree;
    const x2 = (lng2 - userLng) * metersPerLongitudeDegree;
    const y2 = (lat2 - userLat) * metersPerDegree;
    const segmentX = x2 - x1;
    const segmentY = y2 - y1;
    const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
    const fraction = segmentLengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, -(x1 * segmentX + y1 * segmentY) / segmentLengthSquared));
    const nearestX = x1 + fraction * segmentX;
    const nearestY = y1 + fraction * segmentY;
    const distanceSquared = nearestX * nearestX + nearestY * nearestY;
    const segmentDistance = calculateLoopLengthM([[lng1, lat1], [lng2, lat2]]);

    if (distanceSquared < closestDistanceSquared) {
      closestDistanceSquared = distanceSquared;
      progressAtClosestPoint = totalDistance + segmentDistance * fraction;
    }
    totalDistance += segmentDistance;
  }

  return Math.max(0, totalDistance - progressAtClosestPoint);
}

export function getParticipantStateLabel(
  participant,
  isStale,
  timing,
  now,
  raceStartedAt
) {
  if (participant.dnf === true || participant.state === "dnf") return "DNF";
  const missedLoop = getMissedLoopStartNumber(
    participant.joinedAt,
    participant.startedLoopNumber,
    timing,
    now,
    raceStartedAt
  );
  if (missedLoop !== null) return `DNF — missed Loop ${missedLoop} start`;
  const requiredLoop = getRequiredLoopStartNumber(
    participant.joinedAt,
    participant.startedLoopNumber,
    raceStartedAt
  );
  if (timing && requiredLoop === timing.loopNumber) {
    const startDeadlineAt = timing.loopStartedAt + LOOP_START_GRACE_MS;
    return `Start within ${formatCountdown(startDeadlineAt - now)}`;
  }
  if (isStale) return "Last location is stale";
  if (participant.returnedLoopNumber != null &&
      participant.returnedLoopNumber === participant.loopNumber) return "At base · paused";
  if (participant.state === "on-loop") return "On loop";
  if (participant.state === "at-base") return "At base";
  return "Waiting";
}

export function getParticipantRaceStats(
  participant,
  timing,
  isDnf,
  loopLengthM,
  loopCoords
) {
  const completedLaps = Number.isFinite(participant.completedLaps)
    ? Math.max(0, Math.floor(participant.completedLaps))
    : 0;
  let currentLoopDistanceM = 0;
  const hasLocation = Number.isFinite(participant.lat) &&
    Number.isFinite(participant.lng);
  if (!isDnf && timing && hasLocation && loopLengthM > 0 &&
      participant.state === "on-loop" &&
      participant.startedLoopNumber === timing.loopNumber &&
      participant.returnedLoopNumber !== timing.loopNumber) {
    const remainingM = calculateDistanceToBase(
      { latitude: participant.lat, longitude: participant.lng },
      loopCoords
    );
    currentLoopDistanceM = Math.max(0, Math.min(loopLengthM, loopLengthM - remainingM));
  }
  return {
    completedLaps,
    kilometersRun: (completedLaps * loopLengthM + currentLoopDistanceM) / 1000
  };
}
