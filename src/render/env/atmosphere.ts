import {
  BufferGeometry,
  ClampToEdgeWrapping,
  Float32BufferAttribute,
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  type IUniform,
  type Wrapping,
  type WebGLRenderer,
} from 'three';
import { FULLSCREEN_VERT, MULTISCATTER_FRAG, SKYVIEW_FRAG, TRANSMITTANCE_FRAG } from './glsl.ts';

function target(w: number, h: number, wrapS: Wrapping = ClampToEdgeWrapping): WebGLRenderTarget {
  const rt = new WebGLRenderTarget(w, h, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, magFilter: LinearFilter, minFilter: LinearFilter, generateMipmaps: false });
  rt.texture.wrapS = wrapS;
  rt.texture.wrapT = ClampToEdgeWrapping;
  return rt;
}

/** Shared fullscreen-triangle pass runner. */
export class FullscreenPass {
  readonly scene = new Scene();
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mesh: Mesh;
  constructor() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.mesh = new Mesh(g);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }
  render(renderer: WebGLRenderer, mat: ShaderMaterial, rt: WebGLRenderTarget): void {
    this.mesh.material = mat;
    const prev = renderer.getRenderTarget();
    const xr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(rt);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prev);
    renderer.xr.enabled = xr;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** Transmittance + multiple-scattering LUTs (rebuilt when turbidity changes) and the per-frame sky-view LUT. */
export class Atmosphere {
  readonly transLUT = target(256, 64);
  readonly multiLUT = target(32, 32);
  readonly skyLUT: WebGLRenderTarget;
  readonly uniforms: {
    uMieScale: IUniform<number>;
    uTransLUT: IUniform;
    uMultiLUT: IUniform;
    uSunDir: IUniform<Vector3>;
    uMoonDir: IUniform<Vector3>;
    uSunE: IUniform<number>;
    uMoonE: IUniform<number>;
    uCamH: IUniform<number>;
  };
  private readonly transMat: ShaderMaterial;
  private readonly multiMat: ShaderMaterial;
  private readonly skyMat: ShaderMaterial;
  private builtMie = -1;
  private readonly pass: FullscreenPass;

  constructor(pass: FullscreenPass, skyW: number, skyH: number) {
    this.pass = pass;
    this.skyLUT = target(skyW, skyH, RepeatWrapping);
    this.uniforms = {
      uMieScale: { value: 1.5 },
      uTransLUT: { value: this.transLUT.texture },
      uMultiLUT: { value: this.multiLUT.texture },
      uSunDir: { value: new Vector3(0, 1, 0) },
      uMoonDir: { value: new Vector3(0, -1, 0) },
      uSunE: { value: 1 },
      uMoonE: { value: 0 },
      uCamH: { value: 0.07 },
    };
    const mk = (frag: string) => new ShaderMaterial({ vertexShader: FULLSCREEN_VERT, fragmentShader: frag, uniforms: this.uniforms, depthTest: false, depthWrite: false });
    this.transMat = mk(TRANSMITTANCE_FRAG);
    this.multiMat = mk(MULTISCATTER_FRAG);
    this.skyMat = mk(SKYVIEW_FRAG);
  }

  /** Rebuild static LUTs if the aerosol load changed noticeably. */
  ensureStatic(renderer: WebGLRenderer, mieScale: number, force = false): boolean {
    if (!force && Math.abs(mieScale - this.builtMie) < 0.04 * this.builtMie) return false;
    this.uniforms.uMieScale.value = mieScale;
    this.pass.render(renderer, this.transMat, this.transLUT);
    this.pass.render(renderer, this.multiMat, this.multiLUT);
    this.builtMie = mieScale;
    return true;
  }

  renderSkyView(renderer: WebGLRenderer): void {
    this.uniforms.uMieScale.value = this.builtMie;
    this.pass.render(renderer, this.skyMat, this.skyLUT);
  }

  dispose(): void {
    for (const rt of [this.transLUT, this.multiLUT, this.skyLUT]) rt.dispose();
    for (const m of [this.transMat, this.multiMat, this.skyMat]) m.dispose();
  }
}
