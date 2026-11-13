/**
 * World data schema: the contract between the offline data pipeline (tools/pipeline, writes
 * public/data/*) and the runtime (src/render/world, src/core). OWNED BY THE ORCHESTRATOR.
 * Engine-agnostic on purpose: plain JSON + raw binary so a native VR client can load the same files.
 *
 * Frame: metres, +X east, +Y up, +Z south. Origin = meta.origin. 2D polygons are [x, z] rings,
 * counter-clockwise seen from above (+Y), not closed (first point is not repeated). Holes are clockwise.
 */
import type { TrackSurface, Vec2, Vec3 } from '../core/contracts.ts';

export interface WorldData {
  meta: WorldMeta;
  tracks: TrackData[];
  stations: StationData[];
  buildings: BuildingData[];
  roads: RoadData[];
  areas: AreaData[];
  trees: TreeData[];
  furniture: FurnitureData[];
  crossings: CrossingData[];
  landmarks: LandmarkData[];
  terrain: TerrainData;
}

export interface WorldMeta {
  schemaVersion: 1;
  generatedAt: string;
  origin: { lat: number; lon: number; alt: number };
  segment: { from: string; to: string };
  /** Bounds of the detailed corridor. */
  bbox: { minX: number; minZ: number; maxX: number; maxZ: number };
  attribution: string[];
}

export interface TrackData {
  /** 'main-out' = player track in the direction of travel (segment.from → segment.to), 'main-in' = opposite track. */
  id: string;
  /** Smoothed top-of-rail centreline, roughly 1 m spacing, ordered in the direction trams run on it. */
  points: Vec3[];
  surfaces: { s0: number; s1: number; kind: TrackSurface }[];
  /** km/h. */
  speedLimits: { s0: number; s1: number; kmh: number }[];
  /** Arc-lengths where turnouts/crossovers sit (clatter, visual frogs). */
  points_s: number[];
  /** True where the track is shared with road traffic. */
  streetRunning: { s0: number; s1: number }[];
  /**
   * Ranges equipped with overhead wire (OSM electrified=contact_line). Liège T1 has catenary-free sections
   * run on battery (pantograph lowered), so the gaps matter: no poles/wires there, pantograph down.
   * Absent = wired everywhere.
   */
  catenary?: { s0: number; s1: number }[];
}

export interface StationData {
  id: string;
  name: string;
  platforms: {
    trackId: string;
    /** Arc-length on trackId where the tram nose should stop. */
    stopS: number;
    /** Platform side relative to the direction of travel. */
    side: 'left' | 'right';
    polygon: Vec2[];
    /** Platform top height above rail, metres (~0.3). */
    height: number;
    /** Platform length along the track, metres. */
    length?: number;
  }[];
  /** 1 = ordinary stop .. 3 = major hub (passenger volumes, dwell). */
  importance?: number;
}

export interface BuildingData {
  id: string;
  footprint: Vec2[];
  holes?: Vec2[][];
  /** Ground elevation at the footprint. */
  baseY: number;
  /** Height of the eaves above baseY (measured from LiDAR when available). */
  height: number;
  /** 'lidar' | 'levels' | 'tag' | 'guess' — how trustworthy the height is. */
  heightSource: 'lidar' | 'levels' | 'tag' | 'guess';
  levels?: number;
  minHeight?: number;
  roof: { shape: 'flat' | 'gabled' | 'hipped' | 'mansard' | 'pyramidal' | 'skillion' | 'dome'; height: number; colour?: string; material?: string };
  /** OSM building=* value (apartments, house, retail, church, train_station, ...). */
  kind: string;
  name?: string;
  colour?: string;
  material?: string;
  /** Ground-floor use when known (shop=*, amenity=*), for shopfront generation. */
  groundUse?: string;
  shopName?: string;
  startDate?: string;
  /** Building parts belonging to a named landmark are grouped by this id. */
  landmarkId?: string;
  /** Distance from the nearest track centreline, metres (LOD / detail budget). */
  trackDist: number;
  /** Observed street front (merged at load from `facades.json`, see src/world/facades.ts). */
  facade?: FacadeSurvey;
}

export type FacadeFamily = 'terrace' | 'bourgeois' | 'interwar' | 'slab' | 'modern' | 'office' | 'contemporary' | 'institutional' | 'industrial' | 'house';
export type FacadeMaterial = 'brick' | 'bluestone' | 'limestone' | 'render' | 'concrete' | 'glass' | 'metal' | 'boards';

/** One element of a ground floor, left to right as seen from the street. */
export interface GroundItem {
  type: 'shop' | 'door' | 'garage' | 'window' | 'wall';
  /** Relative width (any unit; the items share the wall length in proportion). */
  w: number;
  /** Shops: what the fascia says (omit when unreadable or absent), trade, colours. */
  name?: string;
  /** OSM-like trade: restaurant, cafe, bar, bakery, pharmacy, clothes, hairdresser, bank, estate_agent, supermarket, vacant, ... */
  trade?: string;
  /** '#rrggbb' fascia background and lettering. */
  fascia?: string;
  text?: string;
  /** '#rrggbb' awning cloth, absent = no awning. */
  awning?: string;
  /** Doors and garages: '#rrggbb' leaf colour. */
  colour?: string;
}

/**
 * What a street photo shows of one street front (tools/facade-survey). Every field is optional: the façade grammar
 * keeps its own guess for what is missing. Colours are '#rrggbb' material colours in neutral daylight.
 */
export interface FacadeSurvey {
  /** Footprint edge that was surveyed, and its length in metres (bays and ground items refer to this wall). */
  edge: number;
  len: number;
  family?: FacadeFamily;
  /** Full storeys above the ground floor, below the eaves (attic / dormer levels excluded). */
  upperFloors?: number;
  /** Ground-floor height as a fraction of the wall height (street to eaves). */
  groundRatio?: number;
  /** Window bays of the upper floors. */
  bays?: number;
  wall?: { material: FacadeMaterial; colour: string };
  /** Sills, lintels, bands, surrounds. */
  trim?: { material: FacadeMaterial; colour: string };
  plinth?: string;
  /** Window joinery and front door. */
  frame?: string;
  window?: {
    kind: 'punched' | 'ribbon' | 'curtain';
    /** Window width / bay width and window height / storey height. */
    w?: number;
    h?: number;
    lintel?: 'flat' | 'keystone' | 'segmental' | 'none';
    surround?: boolean;
  };
  bands?: boolean;
  cornice?: { kind: 'wood' | 'stone' | 'slab' | 'none'; colour?: string };
  balcony?: 'none' | 'piano' | 'balconnets' | 'ribbon' | 'loggia';
  bow?: boolean;
  dormers?: boolean;
  ground?: GroundItem[];
  /** Where it was seen: photo id on the imagery service and capture date. */
  src?: { pano: string; date: string };
}

/** `public/data/facades.json`. */
export interface FacadeSurveyFile {
  version: 1;
  attribution: string;
  buildings: Record<string, FacadeSurvey>;
}

export interface RoadData {
  id: string;
  /** OSM highway=* value. */
  kind: string;
  name?: string;
  points: Vec3[];
  width: number;
  lanes: number;
  oneway: boolean;
  surface?: string;
  maxSpeedKmh?: number;
  sidewalk?: 'both' | 'left' | 'right' | 'none';
  bridge?: boolean;
  tunnel?: boolean;
  layer?: number;
}

export interface AreaData {
  id: string;
  kind: 'park' | 'grass' | 'water' | 'plaza' | 'parking' | 'forest' | 'railway' | 'pitch' | 'garden' | 'cemetery' | 'construction';
  name?: string;
  polygon: Vec2[];
  holes?: Vec2[][];
}

export interface TreeData {
  pos: Vec3;
  /** Metres; measured from LiDAR when available. */
  height: number;
  crown?: number;
  species?: string;
  leafType?: 'broadleaved' | 'needleleaved';
}

export interface FurnitureData {
  kind:
    | 'streetLamp' | 'trafficSignal' | 'bench' | 'bollard' | 'wasteBasket' | 'bicycleParking' | 'busStop'
    | 'shelter' | 'fountain' | 'statue' | 'postBox' | 'advertColumn' | 'ticketMachine' | 'tramSignal'
    | 'catenaryPole' | 'flagpole' | 'kiosk' | 'hydrant';
  pos: Vec3;
  /** Heading radians, same convention as ModulePose.yaw; omitted when unknown. */
  yaw?: number;
  name?: string;
  tags?: Record<string, string>;
}

export interface CrossingData {
  id: string;
  kind: 'road' | 'pedestrian' | 'cycle';
  trackId: string;
  /** Arc-length on trackId where the crossing centreline meets the track. */
  s: number;
  /** Id of the crossing road when kind = 'road'. */
  roadId?: string;
  signalised: boolean;
  width: number;
}

export interface LandmarkData {
  id: string;
  name: string;
  altName?: string;
  kind: string;
  pos: Vec3;
  /** Footprint outline for placement of a hand-modelled replacement. */
  outline?: Vec2[];
  wikidata?: string;
}

export interface TerrainData {
  /** Raw little-endian Float32 heights (metres above origin.alt), row-major from north-west. */
  file: string;
  cols: number;
  rows: number;
  /** World X/Z of the north-west sample and spacing in metres. */
  originX: number;
  originZ: number;
  cellSize: number;
  /** Optional draped orthophoto for the distant backdrop. */
  orthophoto?: string;
}
