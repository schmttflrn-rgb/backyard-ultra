import { LOOP_LENGTH_M, ROUTER_URL } from "./config.js";
import {
  calculateLoopLengthM,
  closedLoopFrom
} from "./raceLogic.js";

const TURN_MANEUVERS = new Set([
  "turn",
  "end of road",
  "fork",
  "merge",
  "on ramp",
  "off ramp",
  "roundabout",
  "exit roundabout"
]);

function getManeuverInstruction(maneuver) {
  const { type, modifier } = maneuver || {};
  if (!TURN_MANEUVERS.has(type) || typeof modifier !== "string") return null;
  if (type === "roundabout") {
    return `At the roundabout, take the ${modifier} exit`;
  }
  if (type === "fork") return `Keep ${modifier}`;
  if (type === "end of road") return `At the end of the path, turn ${modifier}`;
  if (type === "merge") return `Merge ${modifier}`;
  return `Turn ${modifier}`;
}

function getRouteDirections(legs) {
  const directions = [];
  let distanceAlongRouteM = 0;
  for (const leg of legs || []) {
    for (const step of leg.steps || []) {
      const instruction = getManeuverInstruction(step.maneuver);
      if (instruction && Number.isFinite(step.distance) && step.distance > 0) {
        directions.push({
          text: step.name ? `${instruction} onto ${step.name}` : instruction,
          distanceAlongRouteM
        });
      }
      if (Number.isFinite(step.distance)) distanceAlongRouteM += step.distance;
    }
  }
  return directions;
}

// Request a foot route through longitude/latitude waypoints.
export async function routeThrough(points) {
  const coordinateList = points
    .map(([lng, lat]) => `${lng},${lat}`)
    .join(";");
  const url = `${ROUTER_URL}${coordinateList}?overview=full&geometries=geojson&steps=true&alternatives=true&continue_straight=false`;

  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(`Could not reach the routing service: ${error.message}`);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error(`The routing service returned invalid JSON: ${error.message}`);
  }
  if (!response.ok) {
    throw new Error(data.message || data.code || `Routing request failed (${response.status}).`);
  }
  if (!Array.isArray(data.routes) || data.routes.length === 0) {
    throw new Error("The routing service did not return a route.");
  }

  const routes = data.routes.map((route) => ({
    coords: route.geometry.coordinates,
    distance: route.distance,
    directions: getRouteDirections(route.legs)
  }));
  return routes.length === 1
    ? routes[0]
    : routes.sort((a, b) => a.distance - b.distance)[0];
}

function quantizeCoordinate(value) {
  return Math.round(value * 1000);
}

function getRoadReuseMeters(coords) {
  const segmentCounts = new Map();
  let reuseMeters = 0;

  for (let index = 1; index < coords.length; index += 1) {
    const [lng1, lat1] = coords[index - 1];
    const [lng2, lat2] = coords[index];
    const keyForward = `${quantizeCoordinate(lng1)},${quantizeCoordinate(lat1)}>${quantizeCoordinate(lng2)},${quantizeCoordinate(lat2)}`;
    const keyReverse = `${quantizeCoordinate(lng2)},${quantizeCoordinate(lat2)}>${quantizeCoordinate(lng1)},${quantizeCoordinate(lat1)}`;
    const exactKey = segmentCounts.has(keyForward) ? keyForward : keyReverse;
    const previousCount = segmentCounts.get(exactKey) || 0;
    segmentCounts.set(exactKey, previousCount + 1);

    if (previousCount > 0) {
      reuseMeters += calculateLoopLengthM([[lng1, lat1], [lng2, lat2]]);
    }
  }

  return reuseMeters;
}

function hasTrueClosedLoop(coords, startLat, startLng) {
  if (coords.length < 4) return false;
  const tolerance = 0.0001;
  const first = coords[0];
  const last = coords[coords.length - 1];
  return Math.abs(first[0] - startLng) <= tolerance &&
    Math.abs(first[1] - startLat) <= tolerance &&
    Math.abs(last[0] - startLng) <= tolerance &&
    Math.abs(last[1] - startLat) <= tolerance;
}

// Retry route radii, then normalize the route geometry to the exact target distance.
export async function generateLoop(startLat, startLng, variant) {
  const start = [startLng, startLat];
  const latitudeRadians = startLat * Math.PI / 180;
  let radius = LOOP_LENGTH_M / 7;
  let bestResult = null;
  let bestScore = Infinity;
  let fallbackResult = null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    for (let angleVariant = 0; angleVariant < 3; angleVariant += 1) {
      const baseAngle = ((variant * 40) + (angleVariant * 40)) * Math.PI / 180;
      const waypoints = [0, 120, 240].map((angleOffset) => {
        const angle = baseAngle + (angleOffset * Math.PI / 180);
        const latitude = startLat + (radius / 111320) * Math.sin(angle);
        const longitude = startLng +
          (radius / (111320 * Math.cos(latitudeRadians))) * Math.cos(angle);
        return [longitude, latitude];
      });

      const result = await routeThrough([start, ...waypoints, start]);
      const coords = closedLoopFrom(result.coords, { lat: startLat, lng: startLng });
      const routeDistance = calculateLoopLengthM(coords);
      if (!Number.isFinite(routeDistance) || routeDistance <= 0) continue;

      const reuseMeters = getRoadReuseMeters(coords);
      const difference = Math.abs(routeDistance - LOOP_LENGTH_M);
      const score = difference + (reuseMeters * 8);
      const isClosedLoop = hasTrueClosedLoop(coords, startLat, startLng);

      fallbackResult ||= { coords, distance: routeDistance, directions: result.directions };
      if (isClosedLoop && reuseMeters / routeDistance < 0.08 && score < bestScore) {
        bestScore = score;
        bestResult = { coords, distance: routeDistance, directions: result.directions };
      }
    }

    if (bestResult &&
        Math.abs(bestResult.distance - LOOP_LENGTH_M) <= LOOP_LENGTH_M * 0.08) {
      break;
    }
    radius *= LOOP_LENGTH_M /
      (bestResult?.distance || fallbackResult?.distance || LOOP_LENGTH_M);
  }

  if (!bestResult) {
    if (!fallbackResult) {
      throw new Error("The routing service could not generate a walking loop.");
    }
    bestResult = fallbackResult;
  }

  // Keep turn cues aligned with the route after its geometry is fitted to 6.7 km.
  const directionScale = LOOP_LENGTH_M / bestResult.distance;
  return {
    ...bestResult,
    directions: bestResult.directions.map((direction) => ({
      ...direction,
      distanceAlongRouteM: direction.distanceAlongRouteM * directionScale
    }))
  };
}
