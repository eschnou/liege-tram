import { Vector3, type DirectionalLight } from 'three';
import type { QualitySettings } from '../../core/contracts.ts';

const _x = new Vector3();
const _y = new Vector3();
const _c = new Vector3();
const UP = new Vector3(0, 1, 0);

/**
 * Single fitted, texel-snapped orthographic shadow frustum that follows a focus point (the tram cab /
 * camera) and is biased forward along the direction of travel. Snapping the centre to whole shadow
 * texels in light space removes shimmering while the focus moves along a long corridor.
 */
export class ShadowRig {
  readonly focus = new Vector3();
  readonly forward = new Vector3(0, 0, -1);
  readonly extent: number;
  private readonly light: DirectionalLight;

  constructor(light: DirectionalLight, q: QualitySettings) {
    this.light = light;
    // Shadow texel ≈ 4–6 cm on high/ultra.
    this.extent = q.tier === 'ultra' ? 150 : q.tier === 'high' ? 110 : q.tier === 'medium' ? 100 : 80;
    light.castShadow = q.shadows;
    const s = light.shadow;
    s.mapSize.set(q.shadowMapSize, q.shadowMapSize);
    const h = this.extent / 2;
    s.camera.left = -h;
    s.camera.right = h;
    s.camera.top = h;
    s.camera.bottom = -h;
    s.camera.near = 1;
    s.camera.far = 1200;
    s.camera.updateProjectionMatrix();
    s.bias = -0.0002;
    s.normalBias = (this.extent / q.shadowMapSize) * 0.9;
    s.radius = q.tier === 'ultra' || q.tier === 'high' ? 2 : 1.5;
  }

  /** dir: unit vector toward the light. */
  update(dir: Vector3): void {
    // Bias the box forward so most of it covers what the driver sees.
    _c.copy(this.focus).addScaledVector(this.forward, this.extent * 0.3);
    // Same basis as Object3D.lookAt for the shadow camera (looking along -dir, up = +Y).
    _x.crossVectors(UP, dir);
    if (_x.lengthSq() < 1e-8) _x.set(1, 0, 0);
    _x.normalize();
    _y.crossVectors(dir, _x).normalize();
    const texel = this.extent / this.light.shadow.mapSize.x;
    const px = Math.round(_c.dot(_x) / texel) * texel;
    const py = Math.round(_c.dot(_y) / texel) * texel;
    const pz = _c.dot(dir);
    _c.set(0, 0, 0).addScaledVector(_x, px).addScaledVector(_y, py).addScaledVector(dir, pz);
    this.light.target.position.copy(_c);
    this.light.position.copy(_c).addScaledVector(dir, 600);
    this.light.target.updateMatrixWorld();
    this.light.updateMatrixWorld();
  }
}
