# Licence of the files in `public/data`

These files are **not** covered by the MIT licence of the source code. They are derived from open data and stay
under the licences of their sources. Keep this notice with the files when you copy or redistribute them.

| File | Source | Licence | Changes made |
|---|---|---|---|
| `world.json`, `line.json`, `ground.bin`, `ground.json`, `surface.bin` (and `tools/pipeline/.seed-routes.json`) | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via the Overpass API | [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | Derived database: clipped to the line corridor, simplified, reprojected to a local frame, partitioned into ground surfaces; building heights and elevations added from the SPW LiDAR below |
| `terrain.bin` (and the heights in `world.json`) | Service public de Wallonie (SPW) — Relief de la Wallonie, MNT / MNS 2021-2022 (LiDAR) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Sampled, resampled to a 20 m grid, trenches filled |
| `ortho.jpg` | Service public de Wallonie (SPW) — Orthophotos 2025, Printemps | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Reprojected, cropped to the line corridor and resampled |
| `facades.json` | Described with a vision model from [Panoramax](https://panoramax.xyz) street photos © Mizuna and Eebie (photo ids in each entry's `src.pano`) | Photos: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The photos are not redistributed. To the extent any right subsists in this description, it is offered under CC BY-SA 4.0 | Factual description only: storeys, bays, colours, shop names |

Some labels come from Wikidata (CC0).

Because the OpenStreetMap-derived files are a derivative database under the ODbL, anyone who redistributes them or
a database built from them must keep the attribution above and offer that database under the ODbL.

SPW data: Géoportail de la Wallonie, https://geoportail.wallonie.be.
