import { calculateLoopLengthM } from "./raceLogic.js";

// Keep Leaflet layers and map mechanics out of the race workflows.
export function createMapView(mapElement, loopLengthElement) {
  const map = L.map(mapElement).setView([52.52, 13.405], 13);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  let gpsMarker = null;
  let loopLine = null;
  let startMarker = null;
  let manualLine = null;
  const participantMarkers = new Map();

  return {
    getCenter() {
      const center = map.getCenter();
      return { lat: center.lat, lng: center.lng };
    },

    setView(position, zoom) {
      map.setView(position, zoom);
    },

    panTo(position) {
      map.panTo(position);
    },

    invalidateSize() {
      map.invalidateSize({ pan: false });
    },

    hasLoop() {
      return loopLine !== null;
    },

    hasStartMarker() {
      return startMarker !== null;
    },

    setStartMarker(start) {
      if (startMarker &&
          startMarker.getLatLng().lat === start.lat &&
          startMarker.getLatLng().lng === start.lng) {
        return;
      }
      if (startMarker) map.removeLayer(startMarker);
      startMarker = L.marker([start.lat, start.lng], {
        title: "Start / Base"
      }).bindTooltip("Start / Base", { permanent: true }).addTo(map);
    },

    drawLoop(coords) {
      const lengthM = calculateLoopLengthM(coords);
      const latlngs = coords.map(([longitude, latitude]) => [latitude, longitude]);
      if (loopLine) map.removeLayer(loopLine);
      loopLine = L.polyline(latlngs, { color: "red", weight: 4 }).addTo(map);
      map.fitBounds(loopLine.getBounds());
      loopLengthElement.textContent = `Loop length: ${(lengthM / 1000).toFixed(2)} km`;
      return lengthM;
    },

    clearLoop() {
      if (loopLine) {
        map.removeLayer(loopLine);
        loopLine = null;
      }
      loopLengthElement.textContent = "";
    },

    clearRaceOverlays() {
      if (gpsMarker) {
        map.removeLayer(gpsMarker);
        gpsMarker = null;
      }
      if (startMarker) {
        map.removeLayer(startMarker);
        startMarker = null;
      }
      if (loopLine) {
        map.removeLayer(loopLine);
        loopLine = null;
      }
      if (manualLine) {
        map.removeLayer(manualLine);
        manualLine = null;
      }
      for (const participantMarker of participantMarkers.values()) {
        map.removeLayer(participantMarker);
      }
      participantMarkers.clear();
      loopLengthElement.textContent = "";
    },

    setGpsPosition(position, name) {
      const tooltipNode = document.createElement("span");
      tooltipNode.textContent = name;
      if (!gpsMarker) {
        gpsMarker = L.marker(position).addTo(map);
        gpsMarker.bindTooltip(tooltipNode, { permanent: true, direction: "top" });
      } else {
        gpsMarker.setLatLng(position);
        gpsMarker.setTooltipContent(tooltipNode);
      }
    },

    drawManualLine(coords) {
      if (manualLine) {
        map.removeLayer(manualLine);
        manualLine = null;
      }
      if (coords.length > 1) {
        const latlngs = coords.map(([lng, lat]) => [lat, lng]);
        manualLine = L.polyline(latlngs, {
          color: "red",
          weight: 4,
          opacity: 0.65
        }).addTo(map);
      }
    },

    clearManualLine() {
      if (manualLine) {
        map.removeLayer(manualLine);
        manualLine = null;
      }
    },

    setDrawingMode(enabled) {
      map.getContainer().style.cursor = enabled ? "crosshair" : "";
    },

    onClick(handler) {
      map.on("click", handler);
    },

    setParticipantMarker(id, position, tooltip) {
      const tooltipNode = document.createElement("span");
      tooltipNode.textContent = tooltip;
      let participantMarker = participantMarkers.get(id);
      if (!participantMarker) {
        participantMarker = L.circleMarker(position, {
          radius: 8,
          color: "#172116",
          weight: 2,
          fillColor: "#c8f169",
          fillOpacity: 0.95
        }).addTo(map);
        participantMarker.bindTooltip(tooltipNode, {
          permanent: true,
          direction: "top",
          offset: [0, -6]
        });
        participantMarkers.set(id, participantMarker);
      } else {
        participantMarker.setLatLng(position);
        participantMarker.setTooltipContent(tooltipNode);
      }
    },

    removeParticipantMarkersExcept(visibleIds) {
      for (const [id, participantMarker] of participantMarkers) {
        if (!visibleIds.has(id)) {
          map.removeLayer(participantMarker);
          participantMarkers.delete(id);
        }
      }
    }
  };
}
