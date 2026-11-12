/**
 * Finished-surface map: what the ground is made of at (x, z) near the route, and how far its finished surface sits
 * above `GroundModel.heightAt` (raised pavements are DIM.kerb = 0.12 m higher; everything else is at ground level).
 *
 *   finished surface Y = ground.heightAt(x, z) + surface.offsetAt(x, z)
 *
 * Baked by tools/bake-ground (from the same planar partition the `ground` part draws) into public/data/surface.bin:
 * a 0.5 m raster within ~150 m of the tracks, one byte per cell (low 7 bits = SURFACE class, bit 7 = raised), stored
 * as 64 x 64-cell tiles behind a tile index and gzip-compressed. Pure TypeScript: no three.js, no DOM (fetch and
 * DecompressionStream only in `loadSurface`), usable by the core, tests and every render part.
 */

export const SURFACE = {
  /** Outside the raster (farther than ~150 m from the tracks). */
  unknown: 0,
  /** Roadway: asphalt / setts carriageway, gutters, road markings. */
  carriageway: 1,
  /** Raised pavement (sidewalk) and kerbstones. */
  pavement: 2,
  /** Pedestrian street, plaza, footway, park path, steps (at ground level). */
  pedestrian: 3,
  /** Cycle track (raised or not, see offsetAt). */
  cycle: 4,
  /** Tram track strip and tram reservation (grass / concrete / setts track bed). */
  track: 5,
  /** Lawn, park, garden, pitch, woodland. */
  green: 6,
  /** Surface car park. */
  parking: 7,
  /** River, pond, basin. */
  water: 8,
  /** Anything else: courtyards, verges, under buildings. */
  background: 9,
} as const;
export type SurfaceClass = (typeof SURFACE)[keyof typeof SURFACE];

/** Height of raised surfaces above ground.heightAt, metres (= DIM.kerb). */
export const SURFACE_KERB = 0.12;
const RAISED = 0x80;

export interface SurfaceMap {
  /** Surface class at (x, z); SURFACE.unknown outside the raster. */
  classAt(x: number, z: number): SurfaceClass;
  /** Metres above ground.heightAt(x, z) of the finished surface: SURFACE_KERB on raised pavements, else 0. */
  offsetAt(x: number, z: number): number;
  /** A pedestrian may stand here (pavement, pedestrian area, green, parking, background, unknown). */
  isWalkable(x: number, z: number): boolean;
  /** A road vehicle may drive here (carriageway, parking). */
  isDrivable(x: number, z: number): boolean;
}

const WALK = new Uint8Array(16);
for (const c of [SURFACE.unknown, SURFACE.pavement, SURFACE.pedestrian, SURFACE.green, SURFACE.parking, SURFACE.background]) WALK[c] = 1;
const DRIVE = new Uint8Array(16);
for (const c of [SURFACE.carriageway, SURFACE.parking]) DRIVE[c] = 1;

/** Binary layout (little endian, after gunzip). */
export const SURFACE_MAGIC = 0x46525553; // 'SURF'
export interface SurfaceHeader {
  x0: number;
  z0: number;
  cell: number;
  tile: number;
  tilesX: number;
  tilesZ: number;
  nTiles: number;
}
/** Header: magic u32, version u32, x0 f64, z0 f64, cell f64, tile u32, tilesX u32, tilesZ u32, nTiles u32 (48 bytes),
 *  then Int32 tile index [tilesX * tilesZ] (-1 = no tile), then nTiles × tile² bytes. */
export const SURFACE_HEADER_BYTES = 48;

/** A map with no data: ground level everywhere, walkable, not drivable. */
export const EMPTY_SURFACE: SurfaceMap = {
  classAt: () => SURFACE.unknown,
  offsetAt: () => 0,
  isWalkable: () => true,
  isDrivable: () => false,
};

/** Decode an (already gunzipped) surface.bin. */
export function decodeSurface(buf: ArrayBuffer): SurfaceMap {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== SURFACE_MAGIC) throw new Error('surface.bin: bad magic');
  const h: SurfaceHeader = {
    x0: dv.getFloat64(8, true),
    z0: dv.getFloat64(16, true),
    cell: dv.getFloat64(24, true),
    tile: dv.getUint32(32, true),
    tilesX: dv.getUint32(36, true),
    tilesZ: dv.getUint32(40, true),
    nTiles: dv.getUint32(44, true),
  };
  const index = new Int32Array(buf.slice(SURFACE_HEADER_BYTES, SURFACE_HEADER_BYTES + h.tilesX * h.tilesZ * 4));
  const data = new Uint8Array(buf, SURFACE_HEADER_BYTES + h.tilesX * h.tilesZ * 4, h.nTiles * h.tile * h.tile);
  const inv = 1 / h.cell;
  const T = h.tile;
  const nx = h.tilesX * T, nz = h.tilesZ * T;
  const raw = (x: number, z: number): number => {
    const i = Math.floor((x - h.x0) * inv), j = Math.floor((z - h.z0) * inv);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return 0;
    const ti = (i / T) | 0, tj = (j / T) | 0;
    const t = index[tj * h.tilesX + ti];
    if (t < 0) return 0;
    return data[t * T * T + (j - tj * T) * T + (i - ti * T)];
  };
  return {
    classAt: (x, z) => (raw(x, z) & 0x7f) as SurfaceClass,
    offsetAt: (x, z) => (raw(x, z) & RAISED ? SURFACE_KERB : 0),
    isWalkable: (x, z) => WALK[raw(x, z) & 0x0f] === 1,
    isDrivable: (x, z) => DRIVE[raw(x, z) & 0x0f] === 1,
  };
}

/** gunzip with the platform's DecompressionStream (browsers, Node ≥ 18). */
export async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

/** Fetch and decode public/data/surface.bin. Resolves to EMPTY_SURFACE (with a warning) when the file is missing. */
export async function loadSurface(baseUrl = '/data/'): Promise<SurfaceMap> {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const r = await fetch(`${base}surface.bin`);
  if (!r.ok) {
    console.warn(`loadSurface: ${base}surface.bin -> HTTP ${r.status}; using ground level everywhere (run node tools/bake-ground/bake.ts)`);
    return EMPTY_SURFACE;
  }
  return decodeSurface(await gunzip(await r.arrayBuffer()));
}

/**
 * A ground sampler whose `heightAt` is the FINISHED surface (ground.heightAt + surface.offsetAt): hand it to code
 * that stands things on the ground (trees, furniture, platform ramps) so nothing sinks into raised pavements.
 * Every other member (normalAt, terrainAt, corridorDistance, ...) is passed through unchanged.
 */
export function finishedGround<G extends { heightAt(x: number, z: number): number }>(ground: G, surface?: SurfaceMap): G {
  if (!surface) return ground;
  return { ...ground, heightAt: (x: number, z: number) => ground.heightAt(x, z) + surface.offsetAt(x, z) };
}
