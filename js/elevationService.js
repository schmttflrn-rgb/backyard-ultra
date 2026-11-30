import { calculateLoopLengthM } from "./raceLogic.js";

const ELEVATION_URL = "https://api.open-meteo.com/v1/elevation";
const SAMPLE_INTERVAL_M = 50;
const REQUEST_BATCH_SIZE = 50;

function sampleRoute(coords) {
  if (!Array.isArray(coords) || coords.length < 2 ||
      coords.some((point) => !Array.isArray(point) ||
        point.length < 2 ||
        !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1]))) {
    throw new Error("The loop has invalid coordinates for elevation lookup.");
  }

  // Keep requests small while sampling densely enough for a useful terrain estimate.
  const samples = [coords[0]];
  let distanceAlongRoute = 0;
  let nextSampleDistance = SAMPLE_INTERVAL_M;

  for (let index = 1; index < coords.length; index += 1) {
    const start = coords[index - 1];
    const end = coords[index];
    const segmentLength = calculateLoopLengthM([start, end]);
    if (segmentLength <= 0) continue;

    while (nextSampleDistance < distanceAlongRoute + segmentLength) {
      const fraction = (nextSampleDistance - distanceAlongRoute) / segmentLength;
      samples.push([
        start[0] + (end[0] - start[0]) * fraction,
        start[1] + (end[1] - start[1]) * fraction
      ]);
      nextSampleDistance += SAMPLE_INTERVAL_M;
    }
    distanceAlongRoute += segmentLength;
  }

  const last = coords[coords.length - 1];
  const lastSample = samples[samples.length - 1];
  if (last[0] !== lastSample[0] || last[1] !== lastSample[1]) {
    samples.push(last);
  }
  return samples;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function calculateElevationGain(elevations) {
  if (!Array.isArray(elevations) || elevations.length < 2 ||
      elevations.some((elevation) => !Number.isFinite(elevation))) {
    throw new Error("The elevation service returned invalid data.");
  }

  // A short median filter reduces false ascent from small terrain-grid fluctuations.
  const filtered = elevations.map((elevation, index) => median([
    elevations[Math.max(0, index - 1)],
    elevation,
    elevations[Math.min(elevations.length - 1, index + 1)]
  ]));

  let gain = 0;
  for (let index = 1; index < filtered.length; index += 1) {
    gain += Math.max(0, filtered[index] - filtered[index - 1]);
  }
  return Math.round(gain);
}

async function fetchElevationBatch(points) {
  const query = new URLSearchParams({
    latitude: points.map(([, latitude]) => latitude.toFixed(5)).join(","),
    longitude: points.map(([longitude]) => longitude.toFixed(5)).join(",")
  });

  let response;
  try {
    response = await fetch(`${ELEVATION_URL}?${query}`);
  } catch (error) {
    throw new Error(`Could not reach the elevation service: ${error.message}`);
  }
  if (!response.ok) {
    throw new Error(`Elevation lookup failed (${response.status}).`);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error(`The elevation service returned invalid JSON: ${error.message}`);
  }
  if (!Array.isArray(data.elevation) || data.elevation.length !== points.length) {
    throw new Error("The elevation service returned an incomplete result.");
  }
  return data.elevation;
}

export async function getLoopElevationGain(coords) {
  const samples = sampleRoute(coords);
  const requests = [];
  for (let index = 0; index < samples.length; index += REQUEST_BATCH_SIZE) {
    requests.push(fetchElevationBatch(samples.slice(index, index + REQUEST_BATCH_SIZE)));
  }
  const batches = await Promise.all(requests);
  return calculateElevationGain(batches.flat());
}
