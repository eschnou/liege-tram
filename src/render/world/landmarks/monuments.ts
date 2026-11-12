/**
 * Monuments of the boulevard d'Avroy, as silhouettes that read from the passing tram (5–30 m away at 30–50 km/h):
 *   - Monument Charles Rogier (1905, Sturbelle): stepped limestone platform, inscribed pedestal, seated bronze
 *     Rogier in a frock coat, a standing allegorical woman on his right holding a drape, a recumbent lion in front
 *     (Commons "Charles Rogier Monument in Parc d'Avroy", ref2.jpg). OSM statue node "Charles Rogier".
 *   - Statue équestre de Charlemagne (Jehotte, 1868): stepped octagonal base, octagonal neo-Romanesque shrine with
 *     red-granite colonnettes and six (here eight) niches with bronze ancestors, carved cornice, upper plinth, bronze
 *     emperor on horseback, ~14 m in all. Position from the geotagged Commons photographs (no OSM node).
 *   - Monument national à la Résistance (1955): two groups of hieratic pale-stone figures ("Résistance armée",
 *     "Résistance intellectuelle", 3.5 m) on pedestals. OSM statue nodes.
 * Figures are built from ellipsoids and tapered limbs; front = −Z in the local frames, yaw turns them.
 */
import { Batch, type BuildEnv, type Landmark } from './common.ts';
import { masKind, MAS } from './materials.ts';
import { Mesher, type V3 } from './mesher.ts';

const PATINA = 0x55705f;
const STONE = 0xc4bfb2;
const STONE_DARK = 0xa8a397;

/** Yaw that turns a local −Z front towards (dx, dz). */
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/** Seated man in a frock coat on a draped seat, ~2.6 m (scale 1). Origin = seat front centre at floor level. */
function seatedMan(m: Mesher): void {
  // draped seat
  m.ellipsoid([0, 0.75, 0.25], 0.62, 0.55, 0.55, 10, 6);
  // legs: thighs forward, shins down
  for (const s of [-1, 1]) {
    m.limb([[0.2 * s, 1.15, 0.15], [0.24 * s, 1.18, -0.42]], 0.17, 0.14);
    m.limb([[0.24 * s, 1.15, -0.45], [0.27 * s, 0.25, -0.58]], 0.13, 0.1);
    m.ellipsoid([0.27 * s, 0.12, -0.7], 0.1, 0.08, 0.2, 8, 4); // shoe
  }
  // coat skirts over the seat
  m.ellipsoid([0, 1.22, 0.05], 0.42, 0.22, 0.4, 10, 5);
  // torso, slightly leaning back
  m.ellipsoid([0, 1.72, 0.1], 0.34, 0.5, 0.24, 10, 7);
  // shoulders, neck, head with side whiskers
  m.ellipsoid([0, 2.1, 0.1], 0.42, 0.13, 0.22, 10, 5);
  m.limb([[0, 2.15, 0.08], [0, 2.32, 0.06]], 0.09, 0.08);
  m.ellipsoid([0, 2.48, 0.04], 0.14, 0.19, 0.16, 10, 7);
  // arms: right hand on the knee, left elbow on the seat back
  m.limb([[0.36, 2.02, 0.1], [0.42, 1.6, 0.05], [0.3, 1.28, -0.3]], 0.1, 0.075);
  m.limb([[-0.36, 2.02, 0.12], [-0.5, 1.6, 0.25], [-0.42, 1.38, 0.0]], 0.1, 0.075);
}

/** Standing draped woman, ~3 m, one arm stretched holding a cloth that falls to the ground. */
function standingWoman(m: Mesher, sd = 1): void {
  for (const s of [-1, 1]) m.limb([[0.13 * s, 0.1, 0], [0.12 * s, 0.9, 0.02], [0.13 * s, 1.55, 0]], 0.1, 0.13);
  m.ellipsoid([0, 1.65, 0], 0.27, 0.25, 0.2, 10, 6); // hips
  m.ellipsoid([0, 2.1, 0.01], 0.25, 0.42, 0.18, 10, 7); // torso
  m.limb([[0, 2.5, 0], [0, 2.62, -0.02]], 0.07, 0.07);
  m.ellipsoid([0, 2.78, -0.02], 0.12, 0.16, 0.13, 10, 6);
  m.ellipsoid([0, 2.84, 0.06], 0.13, 0.13, 0.12, 8, 5); // hair bun
  m.limb([[0.27 * sd, 2.4, 0], [0.55 * sd, 2.2, -0.05], [0.78 * sd, 2.05, -0.1]], 0.075, 0.06); // arm to the drape
  m.limb([[-0.27 * sd, 2.4, 0], [-0.32 * sd, 2.0, 0.05], [-0.25 * sd, 1.7, -0.08]], 0.075, 0.06);
  // the drape: a sheet falling from her hand towards the seated figure and down to the base
  m.grid(4, 6, (i, j, o) => {
    const u = i / 4, v = j / 6;
    o[0] = sd * (0.75 + 0.6 * u + 0.15 * Math.sin(v * 7 + u * 3));
    o[1] = 2.05 * (1 - v) + 0.05;
    o[2] = -0.1 + 0.5 * u * v + 0.08 * Math.sin(u * 9 + v * 2);
  });
}

/** Recumbent lion, ~3.2 m long, head towards −Z. */
function lion(m: Mesher): void {
  m.ellipsoid([0, 0.55, 0.3], 0.55, 0.45, 1.25, 12, 7); // body
  m.ellipsoid([0, 0.85, -0.85], 0.62, 0.62, 0.55, 12, 7); // mane
  m.ellipsoid([0, 0.85, -1.3], 0.3, 0.32, 0.38, 10, 6); // muzzle / face
  m.ellipsoid([0, 0.62, -1.55], 0.18, 0.13, 0.18, 8, 4); // jaw
  for (const s of [-1, 1]) {
    m.limb([[0.35 * s, 0.35, -0.7], [0.4 * s, 0.14, -1.45], [0.38 * s, 0.12, -1.75]], 0.17, 0.14); // front legs stretched
    m.ellipsoid([0.42 * s, 0.32, 1.15], 0.25, 0.32, 0.45, 8, 5); // haunches
  }
  m.limb([[0.1, 0.25, 1.4], [0.6, 0.12, 1.75], [0.95, 0.12, 1.6]], 0.07, 0.05); // tail
}

/** Horse walking with the near foreleg raised, ~3.6 m to the ears, length ~3.4 m, head towards −Z. */
function horse(m: Mesher): void {
  m.ellipsoid([0, 2.05, 0.1], 0.5, 0.62, 1.25, 12, 7); // barrel
  m.ellipsoid([0, 2.15, 0.95], 0.52, 0.58, 0.55, 10, 6); // croup
  m.ellipsoid([0, 2.25, -0.75], 0.5, 0.62, 0.55, 10, 6); // chest
  m.limb([[0, 2.45, -0.95], [0, 2.95, -1.35], [0, 3.25, -1.55]], 0.32, 0.22); // neck
  m.limb([[0, 3.3, -1.6], [0, 3.05, -2.15]], 0.2, 0.13); // head
  for (const s of [-1, 1]) m.ellipsoid([0.08 * s, 3.5, -1.55], 0.04, 0.12, 0.05, 6, 3); // ears
  // legs: near fore raised
  m.limb([[0.25, 1.75, -0.85], [0.3, 1.2, -1.05], [0.28, 1.05, -1.5]], 0.15, 0.08);
  m.limb([[-0.25, 1.75, -0.8], [-0.27, 0.9, -0.85], [-0.27, 0.05, -0.8]], 0.15, 0.08);
  m.limb([[0.27, 1.75, 1.05], [0.3, 0.95, 1.25], [0.28, 0.05, 1.05]], 0.18, 0.08);
  m.limb([[-0.27, 1.75, 1.0], [-0.3, 0.95, 1.05], [-0.28, 0.05, 0.85]], 0.18, 0.08);
  m.limb([[0, 2.4, 1.4], [0, 1.8, 1.75], [0, 1.2, 1.8]], 0.12, 0.07); // tail
}

/** Crowned rider in a long cloak, right arm raised, seated at the saddle. */
function rider(m: Mesher): void {
  for (const s of [-1, 1]) m.limb([[0.32 * s, 2.7, 0.05], [0.42 * s, 2.2, -0.15], [0.38 * s, 1.75, -0.05]], 0.13, 0.1);
  m.ellipsoid([0, 3.25, 0.05], 0.36, 0.55, 0.28, 10, 7); // torso
  // cloak falling over the croup
  m.grid(4, 4, (i, j, o) => {
    const u = i / 4, v = j / 4;
    o[0] = (u - 0.5) * (0.75 + 0.6 * v);
    o[1] = 3.65 - 1.35 * v;
    o[2] = 0.2 + 0.75 * v + 0.12 * Math.sin(u * 6.28);
  });
  m.ellipsoid([0, 3.72, 0.02], 0.4, 0.12, 0.26, 10, 4);
  m.ellipsoid([0, 4.0, 0.0], 0.15, 0.2, 0.17, 10, 6); // head + beard
  m.ellipsoid([0, 3.86, -0.08], 0.13, 0.14, 0.1, 8, 4);
  m.lathe(0, 0, [[0.15, 4.12], [0.16, 4.3], [0.12, 4.33]], 8); // crown (translated below)
  m.limb([[0.36, 3.6, 0], [0.55, 3.95, -0.25], [0.62, 4.35, -0.45]], 0.09, 0.07); // raised arm
  m.limb([[-0.36, 3.6, 0], [-0.42, 3.15, -0.25], [-0.25, 2.95, -0.5]], 0.09, 0.07); // reins
}

/** Hieratic standing figure in pale stone, block-like (Résistance monument), ~3.5 m. */
function stoneFigure(m: Mesher, cloak: boolean): void {
  m.aabox(0, 0, 0, 0.9, 2.3, 0.6);
  m.ellipsoid([0, 2.55, 0], 0.52, 0.55, 0.32, 10, 6);
  m.limb([[0, 3.0, 0], [0, 3.12, 0]], 0.12, 0.12);
  m.ellipsoid([0, 3.3, -0.02], 0.16, 0.22, 0.18, 10, 6);
  if (cloak) m.aabox(0, 0.2, 0.18, 1.0, 2.6, 0.4);
  m.limb([[0.4, 2.7, -0.05], [0.42, 2.0, -0.2], [0.2, 1.7, -0.32]], 0.12, 0.1);
}

export function buildMonuments(env: BuildEnv): Landmark[] {
  const { ground, mats, world } = env;
  const out: Landmark[] = [];
  const track = (x: number, z: number) => {
    // direction towards the nearest point of the corridor: sample a small ring for the smallest distance
    let best = Infinity, bx = 0, bz = 0;
    for (let a = 0; a < 32; a++) {
      const ang = (a / 32) * Math.PI * 2;
      for (const r of [10, 20, 30]) {
        const px = x + Math.cos(ang) * r, pz = z + Math.sin(ang) * r;
        const d = ground.corridorDistance(px, pz);
        if (d + r < best) { best = d + r; bx = Math.cos(ang); bz = Math.sin(ang); }
      }
    }
    return [bx, bz];
  };
  const named = (name: string) => world.furniture.find((f) => f.kind === 'statue' && f.name === name);

  // ───────── Charles Rogier ─────────
  {
    const f = named('Charles Rogier');
    const x = f ? f.pos[0] : -8, z = f ? f.pos[2] : -651;
    const y = ground.heightAt(x, z);
    const [dx, dz] = track(x, z);
    const yaw = yawTo(dx, dz);
    const b = new Batch();
    const st = b.get(mats.masonry), br = b.get(mats.bronze);
    const loc = new Mesher(), bz = new Mesher();
    // stepped platform (canted corners) and pedestal
    loc.color(STONE_DARK, masKind(MAS.limestone));
    const oct = (w: number, d: number, c: number): [number, number][] => [[-w + c, -d], [w - c, -d], [w, -d + c], [w, d - c], [w - c, d], [-w + c, d], [-w, d - c], [-w, -d + c]];
    loc.prism(oct(4.6, 3.2, 1.2), -0.6, 0.35);
    loc.color(STONE, masKind(MAS.limestone));
    loc.prism(oct(3.9, 2.6, 0.9), 0.35, 0.75);
    loc.prism(oct(2.4, 1.6, 0.4), 0.75, 1.05);
    loc.aabox(0, 1.05, 0.2, 2.5, 1.85, 1.7); // pedestal with the inscription
    loc.aabox(0, 2.9, 0.2, 2.8, 0.22, 2.0); // cornice
    loc.aabox(0, 3.12, 0.3, 2.0, 0.3, 1.5); // seat block
    st.appendXf(loc, x, y, z, yaw);
    // bronze group
    bz.color(PATINA, 1);
    const man = new Mesher();
    man.color(PATINA, 1);
    seatedMan(man);
    bz.appendXf(man, -0.1, 2.5, 0.8, 0, 1.45);
    const woman = new Mesher();
    woman.color(PATINA, 1);
    standingWoman(woman, -1);
    bz.appendXf(woman, 1.9, 0.75, 0.0, 0.3, 1.2);
    const li = new Mesher();
    li.color(PATINA, 1);
    lion(li);
    bz.appendXf(li, -1.0, 0.75, -1.65, -Math.PI / 2 + 0.2, 1.2);
    br.appendXf(bz, x, y, z, yaw);
    const near = b.build('rogier', { cast: env.shadows, receive: env.shadows });
    out.push({ name: 'rogier', center: [x, y + 3, z], near, far: null, farFrom: Infinity, hideFrom: env.cheap ? 220 : 450 });
  }

  // ───────── Charlemagne ─────────
  {
    const x = -26, z = -1143;
    const y = ground.heightAt(x, z);
    const yaw = yawTo(0.05, -1); // the emperor rides towards the city (north)
    const b = new Batch();
    const st = b.get(mats.masonry), br = b.get(mats.bronze);
    const seg = 8;
    const a0 = Math.PI / 8;
    const octL = (rr: [number, number][]) => st.lathe(x, z, rr.map(([r, h]) => [r, y + h] as [number, number]), seg, 1, 1, a0, a0 + Math.PI * 2);
    st.color(STONE_DARK, masKind(MAS.limestone));
    octL([[0, -0.5], [4.3, -0.5], [4.3, 0.4], [3.8, 0.4], [3.8, 0.85], [3.3, 0.85], [3.3, 1.3], [0, 1.3]]);
    st.color(STONE, masKind(MAS.limestone));
    octL([[0, 1.3], [3.0, 1.3], [3.0, 2.4], [3.15, 2.5], [3.15, 2.7], [0, 2.7]]);
    // shrine core with niches (dark recess) and colonnettes
    octL([[0, 2.7], [2.15, 2.7], [2.15, 6.2], [0, 6.2]]);
    const R = 2.45;
    for (let k = 0; k < 8; k++) {
      const ang = a0 + (k / 8) * Math.PI * 2;
      // colonnettes in pairs at each corner of the octagon (red granite)
      for (const da of [-0.11, 0.11]) {
        const cx = x + Math.cos(ang + da) * R * 1.02, cz = z + Math.sin(ang + da) * R * 1.02;
        st.color(0x8e5a4c, masKind(MAS.granite));
        st.lathe(cx, cz, ([[0, 2.7], [0.17, 2.7], [0.15, 3.0], [0.13, 5.4], [0.2, 5.55], [0.2, 5.75], [0, 5.75]] as [number, number][]).map(([r, hh]) => [r, y + hh] as [number, number]), 8);
      }
      // niche figure between corners
      const mid = ang + Math.PI / 8;
      const fx = x + Math.cos(mid) * 2.25, fz = z + Math.sin(mid) * 2.25;
      const fig = new Mesher();
      fig.color(0x3d3a30, 0.6);
      stoneFigure(fig, true);
      br.appendXf(fig, fx, y + 2.85, fz, yawTo(Math.cos(mid), Math.sin(mid)), 0.62);
      // arch heads over the niches
      st.color(STONE, masKind(MAS.limestone));
      const ax = x + Math.cos(mid) * 2.45, az = z + Math.sin(mid) * 2.45;
      const ay = yawTo(Math.cos(mid), Math.sin(mid));
      st.aabox(ax, y + 5.55, az, 1.55, 0.65, 0.35, ay);
    }
    st.color(STONE, masKind(MAS.limestone));
    // cornice band, frieze, top
    octL([[0, 6.2], [2.75, 6.2], [2.95, 6.45], [2.95, 7.0], [3.15, 7.2], [3.15, 7.45], [0, 7.45]]);
    // upper plinth for the horse
    st.aabox(x, y + 7.45, z, 2.3, 1.0, 4.6, yaw);
    st.aabox(x, y + 8.45, z, 2.6, 0.25, 4.9, yaw);
    const h = new Mesher();
    h.color(0x4a5a48, 0.8);
    horse(h);
    rider(h);
    br.appendXf(h, x, y + 8.7, z, yaw, 1.45);
    const near = b.build('charlemagne', { cast: env.shadows, receive: env.shadows });
    out.push({ name: 'charlemagne', center: [x, y + 6, z], near, far: null, farFrom: Infinity, hideFrom: env.cheap ? 260 : 600 });
  }

  // ───────── Monument national à la Résistance ─────────
  {
    const groups = world.furniture.filter((f) => f.kind === 'statue' && (f.name === 'Résistance armée' || f.name === 'Résistance intellectuelle'));
    const pts = groups.length ? groups.map((g) => [g.pos[0], g.pos[2]] as [number, number]) : [[48, -873], [46, -853]] as [number, number][];
    const b = new Batch();
    const st = b.get(mats.masonry);
    let cx = 0, cz = 0;
    for (const [px, pz] of pts) {
      const y = ground.heightAt(px, pz);
      const [dx, dz] = track(px, pz);
      const yaw = yawTo(dx, dz);
      const loc = new Mesher();
      loc.color(0xcfcbc1, masKind(MAS.limestone, true));
      loc.aabox(0, -0.5, 0, 4.2, 0.9, 3.2);
      loc.aabox(0, 0.4, 0, 3.0, 2.0, 2.0);
      loc.aabox(0, 2.4, 0, 3.3, 0.25, 2.3);
      loc.color(0xd8d4ca, masKind(MAS.limestone, true));
      const f1 = new Mesher(), f2 = new Mesher();
      f1.color(0xd8d4ca, masKind(MAS.limestone, true));
      f2.color(0xd8d4ca, masKind(MAS.limestone, true));
      stoneFigure(f1, false);
      stoneFigure(f2, true);
      loc.appendXf(f1, -0.55, 2.65, 0, 0);
      loc.appendXf(f2, 0.55, 2.65, 0.1, 0.05);
      st.appendXf(loc, px, y, pz, yaw);
      cx += px / pts.length;
      cz += pz / pts.length;
    }
    const near = b.build('resistance', { cast: env.shadows, receive: env.shadows });
    out.push({ name: 'resistance', center: [cx, ground.heightAt(cx, cz) + 3, cz], near, far: null, farFrom: Infinity, hideFrom: env.cheap ? 200 : 400 });
  }
  return out;
}

export type { V3 };
