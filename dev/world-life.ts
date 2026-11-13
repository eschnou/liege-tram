// City life sandbox: vehicles, pedestrians, other trams, passengers. e.g. dev/world-life.html?view=cab&s=2300&time=17.5
// Whole street: ?parts=life,ground,track,stations,buildings,furniture,vegetation   Debug: window.lifeRender.stats()
// People close-ups: window.people.lineup({ what: 'cast' | 'figures', station: 'Guillemins', dist: 4 }) — puts a line-up on a
// platform and the camera at walking height in front of it (see `people` below).
import { createWorldSandbox } from '../src/render/world/harness.ts';

// ?people=0: keep the old procedural figures (A/B comparisons)
if (new URLSearchParams(location.search).get('people') === '0') (globalThis as { LIFE_PEOPLE?: boolean }).LIFE_PEOPLE = false;
void createWorldSandbox({ parts: ['life'] });

type Vec3 = [number, number, number];
interface Track { offsetPoint(s: number, lateral: number, up: number): Vec3; yawAt(s: number): number }
interface WorldApi {
  whenReady(): Promise<unknown>;
  data: { stations: { name: string; platforms: { trackId: string; stopS: number; side: 'left' | 'right'; height: number }[] }[] };
  tracks: Map<string, Track>;
  ground: { heightAt(x: number, z: number): number };
  cam(p: Vec3, t: Vec3, fov?: number): string;
}
interface LifeApi {
  peopleReady(): Promise<boolean>;
  lineup(o: Record<string, unknown> | null): string;
  lineupTime(t: number | null): number | null;
  lift(x: number, z: number): number;
}
const g = globalThis as unknown as { world: WorldApi; lifeRender: LifeApi; people: unknown };

g.people = {
  /**
   * Line-up on a station platform, people facing the track; camera between them and the track at `camH` (m above the
   * platform), `dist` metres away, looking at chest height. `along`: metres behind the stop mark. Returns the setup.
   */
  async lineup(o: { what?: 'cast' | 'figures'; station?: string; track?: number; along?: number; lateral?: number; dist?: number; camH?: number; side?: number; clip?: string; speed?: number; spacing?: number; fov?: number; t?: number; lookH?: number } = {}) {
    await g.world.whenReady();
    const ok = await g.lifeRender.peopleReady();
    const st = g.world.data.stations.find((s) => s.name.includes(o.station ?? 'Guillemins'))!;
    const p = st.platforms[o.track ?? 0];
    const tr = g.world.tracks.get(p.trackId)!;
    const sgn = p.side === 'right' ? -1 : 1; // offsetPoint: lateral > 0 is left of the direction of travel
    const s = p.stopS - (o.along ?? 14);
    const c = tr.offsetPoint(s, sgn * (o.lateral ?? 3.4), 0);
    const k = tr.offsetPoint(s, 0, 0);
    let fx = k[0] - c[0], fz = k[2] - c[2];
    const l = Math.hypot(fx, fz);
    fx /= l;
    fz /= l;
    const yaw = Math.atan2(-fx, -fz);
    g.lifeRender.lineup({ x: c[0], z: c[2], yaw, what: o.what ?? 'cast', clip: o.clip ?? 'idle', speed: o.speed ?? 1.3, spacing: o.spacing ?? 0.95 });
    if (o.t !== undefined) g.lifeRender.lineupTime(o.t);
    const y = g.world.ground.heightAt(c[0], c[2]) + g.lifeRender.lift(c[0], c[2]);
    const d = o.dist ?? 4;
    // side offset along the line (+ = towards the line's right end)
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const so = o.side ?? 0;
    const eye: Vec3 = [c[0] + fx * d + rx * so, y + (o.camH ?? 1.6), c[2] + fz * d + rz * so];
    g.world.cam(eye, [c[0] + rx * so, y + (o.lookH ?? 1.0), c[2] + rz * so], o.fov ?? 50);
    return { ok, station: st.name, x: +c[0].toFixed(1), z: +c[2].toFixed(1), yaw: +yaw.toFixed(3) };
  },
  /**
   * Free camera standing on a platform: `along` metres before the stop mark (negative = beyond it), `lateral` from the
   * track centreline towards the platform, eye `h` above the platform, looking `look` metres further along the track
   * (negative = towards the arriving tram) and `lookLat` from the centreline. Waits `wait` ms after people load.
   */
  async platformCam(o: { station?: string; track?: number; along?: number; lateral?: number; h?: number; look?: number; lookLat?: number; lookH?: number; fov?: number; wait?: number } = {}) {
    await g.world.whenReady();
    await g.lifeRender.peopleReady();
    const st = g.world.data.stations.find((s) => s.name.includes(o.station ?? 'Guillemins'))!;
    const p = st.platforms[o.track ?? 0];
    const tr = g.world.tracks.get(p.trackId)!;
    const sgn = p.side === 'right' ? -1 : 1;
    const s = p.stopS - (o.along ?? 10);
    const e = tr.offsetPoint(s, sgn * (o.lateral ?? 3.2), 0);
    const y = g.world.ground.heightAt(e[0], e[2]) + g.lifeRender.lift(e[0], e[2]);
    const t = tr.offsetPoint(s + (o.look ?? -20), sgn * (o.lookLat ?? 1.5), 0);
    g.world.cam([e[0], y + (o.h ?? 1.65), e[2]], [t[0], y + (o.lookH ?? 1.3), t[2]], o.fov ?? 60);
    await new Promise((r) => setTimeout(r, o.wait ?? 0));
    return (g.lifeRender as unknown as { stats(): unknown }).stats();
  },
};

/**
 * Gait strip: one walker (`char`) crossing the view from the side, `n` frames over `span` seconds, composed into one
 * overlay image (2 rows) shown on top of the page for the screenshot. Camera fixed at `dist` m, eye at hip height.
 */
(g.people as Record<string, unknown>).strip = async (o: { char?: number; n?: number; span?: number; speed?: number; dist?: number; clip?: string; station?: string; t0?: number } = {}) => {
  const people = g.people as { lineup(o: Record<string, unknown>): Promise<{ x: number; z: number; yaw: number }> };
  const n = o.n ?? 8, span = o.span ?? 1.1, speed = o.speed ?? 1.3;
  const t0 = o.t0 ?? -span;
  const L = await people.lineup({ what: 'cast', clip: o.clip ?? 'walk', speed, dist: o.dist ?? 3.6, camH: 1.0, lookH: 0.9, fov: 45, t: 0, station: o.station });
  // walk across the view: people turned by 90° (their right = the camera's left), only one character
  (g.lifeRender as unknown as { lineup(o: Record<string, unknown>): string }).lineup({ x: L.x, z: L.z, yaw: L.yaw, what: 'cast', clip: o.clip ?? 'walk', speed, only: o.char ?? 0, turn: Math.PI / 2 });
  const w = g.world as unknown as { renderer: { domElement: HTMLCanvasElement } };
  const cv = w.renderer.domElement;
  const tiles: HTMLCanvasElement[] = [];
  const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  for (let i = 0; i < n; i++) {
    // start a step before the stop mark: t0 < 0 puts the walker left of centre (offset along its path)
    g.lifeRender.lineupTime(t0 + (span * i) / n + span / 2);
    await raf();
    await raf();
    await new Promise<void>((r) => requestAnimationFrame(() => {
      const t = document.createElement('canvas');
      const cw = Math.round(cv.width * 0.62), ch = Math.round(cv.height * 0.92);
      t.width = 320;
      t.height = Math.round((320 * ch) / cw);
      t.getContext('2d')!.drawImage(cv, (cv.width - cw) / 2, (cv.height - ch) / 2, cw, ch, 0, 0, t.width, t.height);
      tiles.push(t);
      r();
    }));
  }
  const cols = Math.ceil(n / 2);
  const out = document.createElement('canvas');
  out.width = cols * 320;
  out.height = tiles[0].height * 2;
  const cx = out.getContext('2d')!;
  tiles.forEach((t, i) => {
    cx.drawImage(t, (i % cols) * 320, Math.floor(i / cols) * t.height);
    cx.fillStyle = '#fff';
    cx.font = '16px sans-serif';
    cx.fillText(`${i}`, (i % cols) * 320 + 6, Math.floor(i / cols) * t.height + 20);
  });
  const img = document.createElement('img');
  img.src = out.toDataURL();
  img.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:auto;z-index:99;background:#000';
  document.body.appendChild(img);
  return { tiles: n };
};

/**
 * Camera inside the player's tram: module `m`, `z` metres from its centre along the car (+ = towards the rear),
 * eye 1.65 m above the floor, looking `look` metres along the car (negative = forwards) and `lat` sideways.
 */
(g.people as Record<string, unknown>).saloon = async (o: { m?: number; z?: number; x?: number; look?: number; lat?: number; h?: number; lookH?: number; fov?: number; wait?: number } = {}) => {
  await g.world.whenReady();
  await g.lifeRender.peopleReady();
  const sim = (g.world as unknown as { sim: { trams: { tram: { state: { modules: { pos: number[]; yaw: number }[] } } }[] } }).sim;
  const md = sim.trams[0].tram.state.modules[o.m ?? 1];
  const fx = -Math.sin(md.yaw), fz = -Math.cos(md.yaw), rx = Math.cos(md.yaw), rz = -Math.sin(md.yaw);
  const z = o.z ?? 2, x = o.x ?? 0, look = o.look ?? -6, lat = o.lat ?? 0;
  const p = md.pos;
  const eye: Vec3 = [p[0] - fx * z + rx * x, p[1] + (o.h ?? 1.65), p[2] - fz * z + rz * x];
  const tgt: Vec3 = [eye[0] + fx * -look + rx * lat, p[1] + (o.lookH ?? 1.1), eye[2] + fz * -look + rz * lat];
  g.world.cam(eye, tgt, o.fov ?? 70);
  await new Promise((r) => setTimeout(r, o.wait ?? 500));
  return (g.lifeRender as unknown as { stats(): { counters: unknown } }).stats().counters;
};

/**
 * Level-of-detail check: three characters standing at `d` metres, drawn with each level forced in turn, cropped at
 * their real on-screen size (fov 60°) and enlarged ×`zoom` side by side: [lod0, lod1, lod2] at each distance.
 */
(g.people as Record<string, unknown>).lodStrip = async (o: { chars?: number[]; dists?: number[]; zoom?: number } = {}) => {
  const people = g.people as { lineup(o: Record<string, unknown>): Promise<{ x: number; z: number; yaw: number }> };
  const lr = g.lifeRender as unknown as { lineup(o: Record<string, unknown>): string; lineupTime(t: number | null): unknown };
  const chars = o.chars ?? [0, 12, 19];
  const dists = o.dists ?? [6, 14, 65];
  const w = g.world as unknown as { renderer: { domElement: HTMLCanvasElement } };
  const cv = w.renderer.domElement;
  const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  const rows: HTMLCanvasElement[][] = [];
  for (const d of dists) {
    const row: HTMLCanvasElement[] = [];
    const L = await people.lineup({ what: 'cast', dist: d, camH: 1.6, lookH: 1.3, fov: 60, t: 0, spacing: 0.8 });
    for (let lod = 0; lod < 3; lod++) {
      for (const c of chars) {
        void c;
      }
      lr.lineup({ x: L.x, z: L.z, yaw: L.yaw, what: 'cast', clip: 'idle', spacing: 0.8, lod, only: -1 });
      lr.lineupTime(2);
      await raf();
      await raf();
      await new Promise<void>((r) => requestAnimationFrame(() => {
        // the person's on-screen height at this distance (fov 60° vertical)
        const hpx = (cv.height * 2.2) / (2 * d * Math.tan(Math.PI / 6));
        const cw = Math.max(8, Math.round(hpx * 1.1)), ch = Math.max(8, Math.round(hpx));
        const t = document.createElement('canvas');
        t.width = 300;
        t.height = 300;
        const cx = t.getContext('2d')!;
        cx.imageSmoothingEnabled = d < 20;
        cx.drawImage(cv, (cv.width - cw) / 2, cv.height / 2 - ch * 0.62, cw, ch, 0, 0, 300, 300);
        cx.fillStyle = '#fff';
        cx.font = '15px sans-serif';
        cx.fillText(`${d} m  lod ${lod}  (${Math.round(hpx * 0.8)} px tall)`, 6, 18);
        row.push(t);
        r();
      }));
    }
    rows.push(row);
  }
  const out = document.createElement('canvas');
  out.width = 900;
  out.height = 300 * rows.length;
  const cx = out.getContext('2d')!;
  rows.forEach((row, j) => row.forEach((t, i) => cx.drawImage(t, i * 300, j * 300)));
  const img = document.createElement('img');
  img.src = out.toDataURL();
  img.style.cssText = 'position:fixed;left:0;top:0;height:100vh;width:auto;z-index:99;background:#000';
  document.body.appendChild(img);
  return { rows: rows.length };
};

/**
 * Vehicle close-ups: `vehicles.pose({ type, s, lat, az, dist, h })` puts one vehicle (VT index, vehicleGeo.ts) on the
 * street beside the track at arc length `s` (lateral `lat`, + = left of the direction of travel), facing along the track,
 * and the camera `dist` m from its centre at azimuth `az`° (0 = in front, 90 = its right side, 180 = behind), eye `h` m.
 * Options: lod (0 near, 1 mid, 2 far), flags (VehicleFlag bits), paint (sRGB hex), seed, empty (no driver), time, weather.
 * `vehicles.sheet([pose options…])` renders up to 4 poses into a 2×2 contact sheet shown over the page.
 */
interface PoseOpts { queue?: { s: number; lat: number; types: number[]; gap?: number; flags?: number; yawFlip?: boolean; empty?: boolean }; tp?: number; wait?: number; look?: number[]; view?: string; type?: number; s?: number; lat?: number; az?: number; dist?: number; h?: number; lookH?: number; fov?: number; lod?: number; flags?: number; paint?: number; metal?: number; seed?: number; empty?: boolean; time?: number; weather?: string; row?: boolean; label?: string }
const vehicles = {
  async pose(o: PoseOpts = {}) {
    await g.world.whenReady();
    await g.lifeRender.peopleReady();
    const w = g.world as unknown as { setTime(h: number): number; setWeather(k: string): string };
    if (o.time !== undefined) w.setTime(o.time);
    if (o.weather !== undefined) w.setWeather(o.weather);
    if (o.tp !== undefined) {
      (g.world as unknown as { teleport(s: number, v: number, hold: boolean): void }).teleport(o.tp, 0, true);
      await new Promise((r) => setTimeout(r, o.wait ?? 6000));
    }
    if (o.queue) {
      // vehicles one behind another along the track (lane at lateral q.lat), then the requested view
      const q = o.queue;
      const t0 = [...g.world.tracks.values()][0];
      const half: Record<number, number> = { 0: 2.03, 1: 2.13, 2: 2.38, 3: 2.38, 4: 2.25, 5: 2.23, 6: 2.65, 7: 2.38, 8: 3.8, 9: 6, 14: 2.8, 15: 2.23 };
      let sAt = q.s;
      const list = q.types.map((type, k) => {
        const h = half[type] ?? 2.2;
        sAt += h;
        const p = t0.offsetPoint(sAt, q.lat, 0);
        const yaw = t0.yawAt(sAt) + (q.yawFlip ? Math.PI : 0);
        sAt += h + (q.gap ?? 1.6);
        return { type, x: p[0], z: p[2], yaw, seed: 3100 + k * 977, flags: q.flags ?? 0, empty: q.empty };
      });
      g.lifeRender.lineup({ x: 0, z: 0, what: 'vehicles', list });
      g.lifeRender.lineupTime(0);
    } else if (o.look || o.view) g.lifeRender.lineup(null);
    if (o.look) {
      // free camera along the track: [s, lateral, height, look-at s, lateral, height]
      const t0 = [...g.world.tracks.values()][0];
      const [s0, l0, h0, s1, l1, h1] = o.look;
      const e = t0.offsetPoint(s0, l0, 0), t = t0.offsetPoint(s1, l1, 0);
      g.world.cam([e[0], g.world.ground.heightAt(e[0], e[2]) + h0, e[2]], [t[0], g.world.ground.heightAt(t[0], t[2]) + h1, t[2]], o.fov ?? 55);
      return 'look';
    }
    if (o.view) {
      // harness view (real traffic unless a queue is posed)
      (g.world as unknown as { view(v: string): void }).view(o.view);
      return o.view;
    }
    const tr = [...g.world.tracks.values()][0];
    const s = o.s ?? 1700;
    const c = tr.offsetPoint(s, o.lat ?? -8, 0);
    const yaw = tr.yawAt(s);
    g.lifeRender.lineup({ x: c[0], z: c[2], yaw, what: 'vehicles', only: o.row ? -1 : o.type ?? 1, lod: o.lod ?? 0, flags: o.flags ?? 0, paint: o.paint, metal: o.metal, seed: o.seed, empty: o.empty, speed: 0 });
    g.lifeRender.lineupTime(0);
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const a = ((o.az ?? 40) * Math.PI) / 180, d = o.dist ?? 5.5;
    const y = g.world.ground.heightAt(c[0], c[2]);
    // the line-up places the vehicle's nose at c: aim at its centre (about 2.2 m behind for a car)
    const half = o.row ? 0 : ({ 6: 2.65, 8: 3.8, 9: 6, 10: 5.55, 14: 2.8, 15: 2.22, 2: 2.37, 3: 2.37, 7: 2.37, 4: 2.25, 5: 2.22 } as Record<number, number>)[o.type ?? 1] ?? 2.1;
    // the line-up puts the vehicle's tail at c, its centre half a length ahead
    const cx = c[0] + fx * half, cz = c[2] + fz * half;
    const eye: Vec3 = [cx + d * (fx * Math.cos(a) + rx * Math.sin(a)), y + (o.h ?? 1.5), cz + d * (fz * Math.cos(a) + rz * Math.sin(a))];
    g.world.cam(eye, [cx, y + (o.lookH ?? 0.75), cz], o.fov ?? 50);
    return { x: +c[0].toFixed(1), z: +c[2].toFixed(1), yaw: +yaw.toFixed(3) };
  },
  async sheet(list: PoseOpts[]) {
    const w = g.world as unknown as { renderer: { domElement: HTMLCanvasElement } };
    const cv = w.renderer.domElement;
    const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    const out = document.createElement('canvas');
    out.width = cv.width;
    out.height = cv.height;
    const cx = out.getContext('2d')!;
    for (let i = 0; i < Math.min(4, list.length); i++) {
      await vehicles.pose(list[i]);
      for (let k = 0; k < 4; k++) await raf();
      await new Promise<void>((r) => requestAnimationFrame(() => {
        cx.drawImage(cv, 0, 0, cv.width, cv.height, (i % 2) * cv.width / 2, Math.floor(i / 2) * cv.height / 2, cv.width / 2, cv.height / 2);
        cx.fillStyle = '#fff';
        cx.font = '18px sans-serif';
        cx.fillText(list[i].label ?? `${i}`, (i % 2) * cv.width / 2 + 8, Math.floor(i / 2) * cv.height / 2 + 22);
        r();
      }));
    }
    const img = document.createElement('img');
    img.src = out.toDataURL();
    img.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:99;background:#000';
    document.body.appendChild(img);
    return 'ok';
  },
};
(g as unknown as { vehicles: typeof vehicles }).vehicles = vehicles;
