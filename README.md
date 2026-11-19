# Liège Tram Simulator

A browser simulator of the Liège tram (line T1, CAF Urbos 100): drive from **Gare des Guillemins** to
**Place Saint-Lambert** through a city rebuilt from open data, with traffic, pedestrians, weather and a full
day/night cycle. TypeScript, three.js (WebGL2), Web Audio. The interface is in French.

> Independent, unofficial project by Transcode SRL. Not affiliated with, sponsored or endorsed by OTW/TEC,
> Tram'Ardent, CAF, SNCB or the City of Liège. See [Trademarks](#trademarks).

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
| `npm run data` | open data → `public/data/world.json`, `terrain.bin`, `line.json` | network (Overpass, Walloon geoservices); see the note below |
| `npm run bake` | ground surface partition → `public/data/ground.bin`, `ground.json`, `surface.bin` | CPU, a few minutes |
| `node tools/bake-people/bake.ts` | pedestrian avatars → `public/assets/life/people` | see `public/assets/life/SOURCES.md` |
| `node tools/facade-survey/calibrate.ts`, then `rectify.ts`, a reading pass following `prompt.md`, then `finalize.ts` | street fronts described from street photos → `public/data/facades.json` (prototype, 21 buildings) | network (Panoramax), a vision model for the reading |
| `node --env-file=.env tools/audio-gen/generate.ts` | voices, sound effects, music → `public/assets/audio` | `ELEVENLABS_API_KEY` in a local `.env` (git-ignored) |

`npm run data` reads the LiDAR through the public view service of the Service public de Wallonie, about 240,000
requests on a cold cache. The committed data is enough to build and run; only regenerate when you need to, keep the
cache in `tools/pipeline/.cache`, and lower `lidarConcurrency` in `tools/pipeline/config.ts` to stay polite.

Architecture and module ownership: `docs/ARCHITECTURE.md`. Facts about the vehicle and the line, with sources:
`docs/reference/`.

## Community and support

- **Bugs and feature requests**: [GitHub issues](https://github.com/eschnou/liege-tram/issues).
- **Questions, ideas, showing what you built**: the [Transcode Discord](https://discord.com/invite/3XPsmCRNE2).

## Licence

**The MIT licence covers the source code only.** Copyright © 2026 Transcode SRL
(<hello@transcode.be>) — see [LICENSE](LICENSE).

The data and media committed in `public/` come from third parties or from paid services and keep their own
terms. The MIT licence does not apply to them:

| Path | What | Licence |
|---|---|---|
| `src/`, `tools/`, `dev/`, `marketing/`, `docs/`, root files | source code, documentation | MIT © Transcode SRL |
| `public/landing/` | screenshots of the simulator | MIT © Transcode SRL |
| `public/data/world.json`, `line.json`, `ground.*`, `surface.bin`, `tools/pipeline/.seed-routes.json` | database derived from OpenStreetMap | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) — [details](public/data/LICENSE.md) |
| `public/data/terrain.bin`, `ortho.jpg` | terrain and orthophoto from the Service public de Wallonie | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) — [details](public/data/LICENSE.md) |
| `public/data/facades.json` | street fronts described from Panoramax photos | [details](public/data/LICENSE.md) |
| `public/assets/life/people/` | avatars derived from Microsoft Rocketbox | MIT © 2020 Microsoft — [details](public/assets/life/SOURCES.md) |
| `public/assets/audio/` | voices, sound effects, music generated with ElevenLabs | **not open**: usable only as part of the simulator, no standalone reuse or redistribution — [details](public/assets/audio/LICENSE.md) |

Licences of the bundled libraries (three.js, postprocessing) are in
[`public/THIRD-PARTY-NOTICES.txt`](public/THIRD-PARTY-NOTICES.txt), which ships with the built site.

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL 1.0).
- Terrain and orthophoto: Service public de Wallonie (SPW) — Relief de la Wallonie MNT/MNS 2021-2022 and Orthophotos
  2025 Printemps (CC BY 4.0), modified. [Géoportail de la Wallonie](https://geoportail.wallonie.be).
- Street fronts in `public/data/facades.json` described from [Panoramax](https://panoramax.xyz) photos
  ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)) by Mizuna and Eebie; the photos themselves are not
  redistributed.
- Pedestrian avatars: [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) (MIT).
- Voices, sound effects and music generated with [ElevenLabs](https://elevenlabs.io) — `public/assets/audio/manifest.json`.
- Reference photographs (not redistributed here) from Wikimedia Commons — `docs/reference/photos/SOURCES.md`.
- Rendering: [three.js](https://threejs.org) (MIT), [postprocessing](https://github.com/pmndrs/postprocessing) (Zlib).

## Trademarks

TEC, LETEC, Tram'Ardent, CAF, Urbos and all other names, logos and liveries belong to their owners. They appear only
to depict the real line. The MIT licence grants no right to any trademark, logo, livery or design. Rights holders
can write to <hello@transcode.be> and the depiction will be changed.
