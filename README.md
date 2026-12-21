# Umbra

**Walking directions that keep you in the shade.** Drag the sun across the day and the route bends to stay cool.

On a July noon in Midtown Manhattan, one extra minute of walking cuts time in full sun from 12 minutes to under 3.

## Run it

```
npm install
npm start        # http://localhost:4101
npm test
```

Needs Node 22.13 or newer. No API keys. On Windows you can double-click `start.bat`.

## How it works

1. **Map.** `server/tiles.js` decodes OpenFreeMap vector tiles (OpenStreetMap data) into buildings, streets and landmarks, for any place on Earth. Where that map is sparse, `server/overture.js` adds building outlines from Overture Maps: central Faisalabad goes from 394 buildings to over 4,000.
2. **Graph.** Tiles carry no topology, so `server/graph.js` rebuilds it: split streets where they cross, weld ends that nearly touch, keep bridges separate, keep the largest connected piece.
3. **Shade.** `server/shade.js` rasterises buildings into a 2 m height map and ray-marches from both pavements of every street toward the sun, for every 15 minutes of daylight.
4. **Route.** `engine/route.js` runs Dijkstra with cost = metres + avoidance x sunny metres. The same module runs on the server and in the browser.

**Live.** "Use my location" follows your GPS, moves the start of the walk with you, keeps the sun at the real time, and loads the next piece of map as you near the edge. The browser rounds your position to about 100 m before asking for a map, so Umbra's server never gets the exact one. Without permission it opens your approximate city.

**Search.** OpenStreetMap first, then Overture's business listings, then the neighbourhood. Pasted coordinates work too. "Open in Google Maps" sends the shady route there as a plain link, with its corners as waypoints.

**Why dragging is instant:** the server sends the whole day as one compact byte matrix (time steps x streets), so the browser re-routes every frame with no network calls.

## Deploy

Works on Vercel as is: `vercel.json` builds the static files with `npm run build` and serves `/api/*` from one function, `api/index.js`. Set the project's Root Directory to the repository root, not `public`.

## API

```
POST /api/route
{ "lat": 40.7536, "lon": -73.9832, "date": "2026-07-15", "time": "12:00",
  "from": [40.7500, -73.9879], "to": [40.7572, -73.9785], "avoid": 3 }
```

## Limits

- Where no building height is known, 5 or 6 m is assumed, so shade is a rough estimate. The map says so when most heights are guesses. New York and Barcelona are the best mapped of the presets.
- Street trees and awnings are not in the data.
- Each map covers about 1.2 km across, so a walk has to fit inside that. Move the view and press "Show this area" for the next one.

## Design

60% bleached lilac, 30% aubergine, 10% sun yellow. Painters mix shade from violet because it is sunlight's complement. Yellow appears only for the sun and for "go". Headlines stretch like shadows: wide at dawn, narrow at noon.
