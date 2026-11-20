import { LOOP_LENGTH_M, ROUTER_URL } from "./config.js";
import {
  calculateLoopLengthM,
  closedLoopFrom,
  fitLoopToLength
} from "./raceLogic.js";

// Request a foot route through longitude/latitude waypoints.
export async function routeThrough(points) {
  const coordinateList = points
    .map(([lng, lat]) => `${lng},${lat}`)
    .join(";");
  const url = `${ROUTER_URL}${coordinateList}?overview=full&geometries=geojson`;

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

  const route = data.routes[0];
  return {
    coords: route.geometry.coordinates,
    distance: route.distance
  };
}

// Retry route radii, then normalize the route geometry to the exact target distance.
export async function generateLoop(startLat, startLng, variant) {
  const start = [startLng, startLat];
  const latitudeRadians = startLat * Math.PI / 180;
  let radius = LOOP_LENGTH_M / 7;
  let bestResult = null;
  let bestDifference = Infinity;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const waypoints = [0, 120, 240].map((angleOffset) => {
      const angle = (variant * 40 + angleOffset) * Math.PI / 180;
      const latitude = startLat + (radius / 111320) * Math.sin(angle);
      const longitude = startLng +
        (radius / (111320 * Math.cos(latitudeRadians))) * Math.cos(angle);
      return [longitude, latitude];
    });
    const result = await routeThrough([start, ...waypoints, start]);
    const coords = closedLoopFrom(result.coords, { lat: startLat, lng: startLng });
    const routeDistance = calculateLoopLengthM(coords);
    if (!Number.isFinite(routeDistance) || routeDistance <= 0) {
      throw new Error("The routing service returned an invalid route distance.");
    }
    const difference = Math.abs(routeDistance - LOOP_LENGTH_M);

    if (difference < bestDifference) {
      bestDifference = difference;
      bestResult = { coords, distance: routeDistance };
    }
    if (difference <= LOOP_LENGTH_M * 0.005) break;
    radius *= LOOP_LENGTH_M / routeDistance;
  }

  const exactCoords = fitLoopToLength(bestResult.coords, LOOP_LENGTH_M);
  return { coords: exactCoords, distance: LOOP_LENGTH_M };
}
