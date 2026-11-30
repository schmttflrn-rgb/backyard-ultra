# Backyard Ultra Tracker

A browser-based race companion for hosts and participants in a Backyard Ultra. A host selects the race base on the map, creates a room, and publishes a 6.7 km loop. Participants join with the room code, share their location, and see race timing, distance, and route guidance.

## Features

- Separate host and participant views, with the option to switch roles.
- Map-selected race starting point.
- Generated walking routes or host-drawn routes.
- Loops normalized to exactly 6,700 m in the app's map geometry.
- Estimated elevation gain and participant turn guidance.
- Shared hourly start schedule, participant locations, lap totals, and status.

## Run locally

The app is static and has no package manager or build step. Serve the repository root over HTTP; opening `index.html` directly as a file will not work because the app uses JavaScript modules.

On Windows with Python installed:

```powershell
py -m http.server 4173
```

Then open <http://localhost:4173/>. Localhost is treated as a secure context by modern browsers, which is needed for geolocation. For phone testing outside the local network, use an HTTPS hosting preview.

The app connects to the Firebase project configured in `js/config.js`; a local static server does not isolate race data. Configure and test with a dedicated Firebase project if you do not intend to use the configured project.

## Firebase setup and deployment

1. Install the Firebase CLI and select the intended project with `firebase use`.
2. In Firebase Console, enable **Authentication → Sign-in method → Anonymous** and add the site's domain under **Authentication → Settings → Authorized domains**.
3. Review `database.rules.json` against your access requirements, then deploy the rules with `firebase deploy --only database`.
4. Deploy the site with `firebase deploy --only hosting`.

To publish a temporary preview rather than production:

```powershell
firebase hosting:channel:deploy phone-test --expires 7d
```

Add the preview hostname to Firebase Authentication's authorized domains if sign-in or race operations fail. `firebase.json` configures the hosting headers and identifies the Realtime Database rules file.

The Firebase web configuration in `js/config.js` is client-side configuration, not a server secret. Do not put service-account credentials or other privileged secrets in the browser app; enforce access through Firebase Authentication and database rules.

## Host and participant workflow

1. Choose **Host** or **Participant**. Use **Change selection** to return to the role chooser.
2. As host, choose the base by selecting **Choose start on map** and tapping the map. Create the race, generate a walking loop or draw one, review it, lock the loop, then start the race.
3. As participant, enter the four-letter room code and a display name. Allow location access to share live position and receive on-screen guidance.
4. The race uses a shared Firebase server-clock offset so participants see the same hourly starts.

## Routing, maps, and elevation

- Map tiles come from OpenStreetMap; routing uses the OSRM foot-routing service at `routing.openstreetmap.de`; elevation samples come from Open-Meteo.
- Generated routes use foot-routing alternatives, then their coordinates are scaled around the base to fit the exact 6.7 km target. This adjustment can move parts of a route slightly away from mapped paths. Hosts should inspect the route before locking it and verify it is safe and accessible in person.
- Elevation gain is an estimate based on sampled terrain data, not a survey-grade measurement.
- Generated-loop directions come from routing steps. Manually drawn loops use approximate turn cues based on route geometry. GPS accuracy and route matching can affect the displayed distance and next instruction.
- These public services are subject to availability, usage policies, and rate limits. The app needs an internet connection to load maps and use routing/elevation services.

## Location data and access

Participant display names, location updates, and race progress are stored in Firebase Realtime Database. Share room codes only with intended participants. Anonymous Firebase Authentication is required.

The current database rules allow any authenticated client that knows a room code to read that room; they do not prove room membership. Do not treat a room code as strong authorization or use this configuration for sensitive location data without adding membership-aware access controls and reviewing the rules.

## Project layout

- `index.html`, `styles.css` — app interface and presentation.
- `js/app.js` — role, race, GPS, and UI workflows.
- `js/raceLogic.js` — loop geometry and race calculations.
- `js/routeService.js`, `js/elevationService.js` — external routing and elevation requests.
- `js/mapView.js` — Leaflet map presentation.
- `js/firebaseClient.js`, `js/roomRepository.js` — Firebase initialization and room persistence.
- `firebase.json`, `database.rules.json` — Hosting configuration, security headers, and database rules.
- `vendor/` — locally hosted Leaflet and Firebase browser libraries and Leaflet image assets.
