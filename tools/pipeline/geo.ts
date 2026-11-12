/**
 * Projections.
 *  - Local frame: east-north tangent plane at the origin (exact ENU through ECEF), mapped to
 *    x = east, z = −north. Heights are not taken from ENU "up" (which drops ~1 m over 3.5 km) but
 *    from orthometric altitude minus origin.alt, so level ground stays level.
 *  - Belgian Lambert 2008 (EPSG:3812, ETRS89 / GRS80, Lambert conformal conic 2SP), the native CRS of
 *    the Walloon LiDAR services. WGS84 is treated as ETRS89 (sub-metre difference, below OSM accuracy).
 *  - Belgian Lambert 72 (EPSG:31370) is provided too (with the BD72 Helmert shift) for completeness.
 */

const A = 6378137;
const F_WGS = 1 / 298.257223563;
const E2_WGS = F_WGS * (2 - F_WGS);
const DEG = Math.PI / 180;

export interface LatLon {
  lat: number;
  lon: number;
}

function ecef(lat: number, lon: number, h: number, a = A, e2 = E2_WGS): [number, number, number] {
  const p = lat * DEG;
  const l = lon * DEG;
  const sp = Math.sin(p);
  const n = a / Math.sqrt(1 - e2 * sp * sp);
  return [(n + h) * Math.cos(p) * Math.cos(l), (n + h) * Math.cos(p) * Math.sin(l), (n * (1 - e2) + h) * sp];
}

function ecefToGeodetic(x: number, y: number, z: number, a = A, e2 = E2_WGS): [number, number, number] {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  let h = 0;
  for (let i = 0; i < 8; i++) {
    const s = Math.sin(lat);
    const n = a / Math.sqrt(1 - e2 * s * s);
    h = p / Math.cos(lat) - n;
    lat = Math.atan2(z, p * (1 - (e2 * n) / (n + h)));
  }
  return [lat / DEG, lon / DEG, h];
}

/** Local tangent-plane projection centred on an origin. */
export class LocalFrame {
  readonly lat0: number;
  readonly lon0: number;
  private readonly o: [number, number, number];
  private readonly sl: number;
  private readonly cl: number;
  private readonly sp: number;
  private readonly cp: number;

  constructor(lat0: number, lon0: number) {
    this.lat0 = lat0;
    this.lon0 = lon0;
    this.o = ecef(lat0, lon0, 0);
    this.sp = Math.sin(lat0 * DEG);
    this.cp = Math.cos(lat0 * DEG);
    this.sl = Math.sin(lon0 * DEG);
    this.cl = Math.cos(lon0 * DEG);
  }

  /** WGS84 → [x east, z south] metres. */
  toXZ(lat: number, lon: number): [number, number] {
    const [X, Y, Z] = ecef(lat, lon, 0);
    const dx = X - this.o[0];
    const dy = Y - this.o[1];
    const dz = Z - this.o[2];
    const e = -this.sl * dx + this.cl * dy;
    const n = -this.sp * this.cl * dx - this.sp * this.sl * dy + this.cp * dz;
    return [e, -n];
  }

  /** [x, z] → WGS84 (point on the ellipsoid below the tangent-plane point). */
  toLatLon(x: number, z: number): LatLon {
    const e = x;
    const n = -z;
    // Tangent plane point in ECEF, then drop vertically onto the ellipsoid; refine with Newton.
    let guess: LatLon;
    {
      const X = this.o[0] - this.sl * e - this.sp * this.cl * n;
      const Y = this.o[1] + this.cl * e - this.sp * this.sl * n;
      const Z = this.o[2] + this.cp * n;
      const [la, lo] = ecefToGeodetic(X, Y, Z);
      guess = { lat: la, lon: lo };
    }
    for (let i = 0; i < 3; i++) {
      const [gx, gz] = this.toXZ(guess.lat, guess.lon);
      const dLat = (-(z - gz) / 111_132) ;
      const dLon = (x - gx) / (111_320 * Math.cos(guess.lat * DEG));
      guess = { lat: guess.lat + dLat, lon: guess.lon + dLon };
    }
    return guess;
  }
}

// ───────────── Lambert conformal conic (2SP) ─────────────

interface LccParams {
  a: number;
  f: number;
  lat1: number;
  lat2: number;
  lat0: number;
  lon0: number;
  fe: number;
  fn: number;
}

class Lcc {
  private readonly a: number;
  private readonly e: number;
  private readonly n: number;
  private readonly F: number;
  private readonly rF: number;
  private readonly lon0: number;
  private readonly fe: number;
  private readonly fn: number;

  constructor(p: LccParams) {
    this.a = p.a;
    this.e = Math.sqrt(p.f * (2 - p.f));
    const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - this.e * this.e * Math.sin(phi) ** 2);
    const m1 = m(p.lat1 * DEG);
    const m2 = m(p.lat2 * DEG);
    const t1 = this.t(p.lat1 * DEG);
    const t2 = this.t(p.lat2 * DEG);
    this.n = (Math.log(m1) - Math.log(m2)) / (Math.log(t1) - Math.log(t2));
    this.F = m1 / (this.n * Math.pow(t1, this.n));
    this.rF = this.a * this.F * Math.pow(this.t(p.lat0 * DEG), this.n);
    this.lon0 = p.lon0 * DEG;
    this.fe = p.fe;
    this.fn = p.fn;
  }

  private t(phi: number): number {
    const es = this.e * Math.sin(phi);
    return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - es) / (1 + es), this.e / 2);
  }

  forward(lat: number, lon: number): [number, number] {
    const r = this.a * this.F * Math.pow(this.t(lat * DEG), this.n);
    const th = this.n * (lon * DEG - this.lon0);
    return [this.fe + r * Math.sin(th), this.fn + this.rF - r * Math.cos(th)];
  }

  inverse(E: number, N: number): LatLon {
    const dx = E - this.fe;
    const dy = this.rF - (N - this.fn);
    const r = Math.sign(this.n) * Math.hypot(dx, dy);
    const t = Math.pow(r / (this.a * this.F), 1 / this.n);
    const th = Math.atan2(dx, dy);
    let phi = Math.PI / 2 - 2 * Math.atan(t);
    for (let i = 0; i < 10; i++) {
      const es = this.e * Math.sin(phi);
      phi = Math.PI / 2 - 2 * Math.atan(t * Math.pow((1 - es) / (1 + es), this.e / 2));
    }
    return { lat: phi / DEG, lon: (th / this.n + this.lon0) / DEG };
  }
}

/** EPSG:3812 ETRS89 / Belgian Lambert 2008. */
const L08 = new Lcc({
  a: 6378137,
  f: 1 / 298.257222101,
  lat1: 49.83333333333334,
  lat2: 51.16666666666666,
  lat0: 50.797815,
  lon0: 4.359215833333333,
  fe: 649328,
  fn: 665262,
});

export function toLambert2008(lat: number, lon: number): [number, number] {
  return L08.forward(lat, lon);
}
export function fromLambert2008(E: number, N: number): LatLon {
  return L08.inverse(E, N);
}

/** EPSG:31370 BD72 / Belgian Lambert 72 (International 1924 ellipsoid + 7-parameter shift). */
const L72 = new Lcc({
  a: 6378388,
  f: 1 / 297,
  lat1: 51.16666723333333,
  lat2: 49.8333339,
  lat0: 90,
  lon0: 4.367486666666666,
  fe: 150000.013,
  fn: 5400088.438,
});
// EPSG:15929 BD72 → WGS84 (Position Vector), inverted for WGS84 → BD72.
const H = { tx: -106.8686, ty: 52.2978, tz: -103.7239, rx: 0.3366, ry: -0.457, rz: 1.8422, s: -1.2747 };
const AS = Math.PI / 180 / 3600;

export function toLambert72(lat: number, lon: number): [number, number] {
  const [X, Y, Z] = ecef(lat, lon, 0);
  // Inverse of BD72→WGS84 Position Vector transform (small-angle).
  const s = 1 + H.s * 1e-6;
  const x = X - H.tx;
  const y = Y - H.ty;
  const z = Z - H.tz;
  const rx = H.rx * AS;
  const ry = H.ry * AS;
  const rz = H.rz * AS;
  const bx = (x + rz * y - ry * z) / s;
  const by = (-rz * x + y + rx * z) / s;
  const bz = (ry * x - rx * y + z) / s;
  const f = 1 / 297;
  const [la, lo] = ecefToGeodetic(bx, by, bz, 6378388, f * (2 - f));
  return L72.forward(la, lo);
}

/** Haversine distance in metres (sanity checks). */
export function haversine(a: LatLon, b: LatLon): number {
  const R = 6371008.8;
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
