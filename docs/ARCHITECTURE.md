# Tram de Liège — simulator architecture

Goal: the most realistic browser simulator possible of the Liège tram (line T1, CAF Urbos), driven from the
cab through a living city, with day/night and weather. First playable target: one hyper-detailed segment,
**Gare des Guillemins → Place Saint-Lambert**. Targets: Chrome/Safari on Apple Silicon (primary) and Meta Quest
via WebXR (same code, lower quality tier). UI language: French.

## Stack

TypeScript (strict, `erasableSyntaxOnly`: no enums / parameter properties / namespaces), Vite, three.js r187
with `WebGLRenderer` (WebGL2 — chosen over WebGPU because WebXR on Quest is mature there), Web Audio, vitest.
Imports use explicit `.ts` extensions. Node 24 runs `.ts` tools directly (`node tools/x.ts`).

## Layers and the one rule that matters

```
tools/pipeline  ──writes──▶ public/data/*   (offline; open data → engine-agnostic JSON + binaries)
src/world/schema.ts          data contract (pipeline ↔ runtime)
src/core/**                  simulation: NO three.js, NO DOM, NO Web Audio. Pure TS, deterministic fixed step.
src/render/**                three.js views of core state + world data
src/audio/**                 Web Audio, fully procedural (no samples required)
src/input/**                 keyboard / gamepad / XR controllers → TramControlState
src/ui/**                    DOM HUD + menus (desktop). In VR the cab's own displays carry the information.
src/xr/**                    WebXR session, VR cab interaction
src/app/**                   composition root, game loop, modes (orchestrator)
```

`src/core` must stay free of browser and three.js imports: it is what gets reused by a native VR client, by
tests, and by replays. Render/audio/ui only *read* core state and react to `SimEvent`s; they never drive
simulation outcomes. Core runs at a fixed 120 Hz step; render interpolates.

Shared contracts — **read these first, never edit them** (propose changes in your final report):
`src/core/contracts.ts`, `src/world/schema.ts`, `src/render/context.ts`, `src/render/sandbox.ts`.

Coordinate frame everywhere: metres, +X east, +Y up, +Z south (north = −Z). `yaw = 0` faces −Z, positive is
counter-clockwise seen from above. SI units internally; km/h only for display.

## Module ownership (one owner per directory; write only inside what you own)

| Module | Directory | Public entry (`index.ts`) |
|---|---|---|
| Data pipeline | `tools/pipeline/`, `public/data/` | `npm run data` → `public/data/world.json` (+ `.bin`) matching `WorldData` |
| Reference dossier | `docs/reference/` | markdown facts with sources |
| Core track + tram | `src/core/events.ts`, `src/core/track/`, `src/core/tram/` | `EventBus`, `createTrackPath(data)`, `URBOS_LIEGE`, `Tram`, `defaultControls()` |
| Core environment | `src/core/env/` | `Environment` (`state: EnvState`, `step(dt)`, `setTime`, `setWeather`) |
| Sky & weather render | `src/render/env/` | `createSkyEnvironment(ctx)` → `{ update(env, dt), sunLight, uniforms, dispose }` |
| Tram model | `src/render/tram/` | `createTramModel(spec, quality)` → `{ root, cabEye, update(state, controls, env, dt) }` |
| Audio | `src/audio/` | `createAudio()` → `{ resume(), update(dt, frame), onEvent(e), setMasterVolume(v) }` |
| Input | `src/input/` | `createInput(target)` → `{ update(dt): TramControlState, onAction(fn), bindings }` |
| HUD | `src/ui/` | `createHud(root)` → `{ update(view), showHelp(bool) }` |
| World render (later) | `src/render/world/<part>/` | track, ground/roads, buildings, vegetation, furniture, stations, landmarks |
| City life (later) | `src/core/traffic/`, `src/core/peds/`, `src/render/life/` | vehicles, pedestrians, other trams |

Each module also owns `dev/<module>.html` + `dev/<module>.ts` (a sandbox built on `createSandbox()` from
`src/render/sandbox.ts`) and `public/assets/<module>/`.

## Working rules

- A shared Vite dev server is already running on **http://localhost:5173** — do not start another, do not run
  `npm install` (ask for a dependency in your report; three's `three/addons/*` and `postprocessing` are installed).
- Verify, don't assume: `npx tsc --noEmit` (only errors in your own files are yours — other modules are being
  written at the same time), `npx vitest run <your dir>` for core logic, and for anything visible take
  screenshots with `node tools/shot.mjs dev/<module>.html shots/<module>/<name>.png --wait=4000` then **look at
  the PNG** (Read tool) and iterate until it actually looks right. The script fails on console errors.
  `--eval="js"` runs code in the page first (`window.sandbox` exposes renderer/scene/camera/controls); add your
  own `window.<module>` debug hooks for time of day, camera presets, etc.
- Realism bar: physically based materials, real dimensions, real-world colours, no placeholder cubes left in
  what you ship. Prefer geometry + procedural (canvas/shader) textures generated at runtime; CC0 assets
  (Poly Haven, ambientCG) are allowed if small (≤1k textures, jpg/webp, a few MB per module) — list every
  downloaded file with URL and licence in `public/assets/<module>/SOURCES.md`.
- Performance is part of realism: instancing and merged geometry, no per-frame allocation in `update` paths,
  honour `QualitySettings` (`quest` tier must stay cheap: no post-processing, few draw calls, no real-time shadows).
- Everything visible must work for every `EnvState`: noon, dusk, night, rain. Emissive parts (lamps, windows,
  displays) follow `env.streetLights` / `env.windowsLit` / the tram's own controls.
- No git commits (the orchestrator commits). No docs other than what your brief asks for.
- Final report: what you built, the public API as implemented, how you verified it (paths of screenshots worth
  looking at), known gaps, and any contract change you need. Keep it short and factual; say plainly what does
  not work yet.
