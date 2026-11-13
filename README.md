# Liège Tram Simulator

A browser simulator of the Liège tram (line T1, CAF Urbos 100): drive from **Gare des Guillemins** to
**Place Saint-Lambert** through a city rebuilt from open data, with traffic, pedestrians, weather and a full
day/night cycle. TypeScript, three.js (WebGL2), Web Audio. The interface is in French.

> Unofficial fan project. Not affiliated with, endorsed by or connected to TEC, OTW, Tram'Ardent or CAF.
> Names and liveries are used for realism only.

## Run it

Requires Node 24 (the tools run `.ts` files directly).

```sh
npm install
npm run dev        # http://localhost:5173
```

`npm run build` type-checks and writes the static site to `dist/`; `npm test` runs the simulation tests.

Everything the app needs at runtime is committed (`public/data`, `public/assets`). No API key or environment
variable is needed to build, run or deploy.

## Deploy

The site is fully static. `amplify.yml` builds it on AWS Amplify Hosting (Node 24, `npm ci`, `npm run build`,
artifacts in `dist/`); any static host works the same way.

## Regenerating data and assets (optional, offline)

| Command | What it does | Needs |
|---|---|---|
| `npm run data` | open data → `public/data/world.json`, `terrain.bin`, `line.json` | network (Overpass, Walloon geoservices) |
| `npm run bake` | ground surface partition → `public/data/ground.bin`, `ground.json`, `surface.bin` | CPU, a few minutes |
| `node tools/bake-people/bake.ts` | pedestrian avatars → `public/assets/life/people` | see `public/assets/life/SOURCES.md` |
| `node tools/facade-survey/calibrate.ts`, then `rectify.ts`, a reading pass following `prompt.md`, then `finalize.ts` | street fronts described from street photos → `public/data/facades.json` (prototype, 21 buildings) | network (Panoramax), a vision model for the reading |
| `node --env-file=.env tools/audio-gen/generate.ts` | voices, sound effects, music → `public/assets/audio` | `ELEVENLABS_API_KEY` in a local `.env` (git-ignored) |

Architecture and module ownership: `docs/ARCHITECTURE.md`. Facts about the vehicle and the line, with sources:
`docs/reference/`.

## Credits and licences

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Terrain (LiDAR) and orthophotos © Service public de Wallonie.
- Street fronts in `public/data/facades.json` described from [Panoramax](https://panoramax.xyz) photos (CC BY-SA 4.0) by
  Eebie and Mizuna; the photos themselves are not redistributed.
- Pedestrian avatars: [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) (MIT) —
  `public/assets/life/SOURCES.md`.
- Voices, sound effects and music generated with ElevenLabs — `public/assets/audio/manifest.json`.
- Reference photographs (not redistributed here) from Wikimedia Commons — `docs/reference/photos/SOURCES.md`.
