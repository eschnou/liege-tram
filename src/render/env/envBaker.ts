import { PMREMGenerator, type CubeCamera, type Scene, type ShaderMaterial, type Texture, type WebGLCubeRenderTarget, type WebGLRenderer } from 'three';

/**
 * Time-sliced, double-buffered PMREM regeneration.
 *
 * A full PMREMGenerator.fromCubemap() costs ~5 ms of GPU on an M-series Mac (GGX filtering of a 256²
 * cube with 256 samples per texel) — a visible hitch on Quest. This drives the generator's own filter
 * materials one mip level per frame into a back buffer and swaps when complete, and lowers the GGX
 * sample count (the lod bias is adjusted to match, so the result is not noisier).
 *
 * Relies on PMREMGenerator internals of three r187 (pinned); falls back to the public API if they are
 * missing.
 */

interface PmremInternals {
  _cubeSize: number;
  _sourceTarget: WebGLCubeRenderTarget | null;
  _ggxMaterial: ShaderMaterial | null;
  _integrationMaterial: ShaderMaterial | null;
  _setSize(size: number): void;
  _allocateTarget(): WebGLCubeRenderTarget;
  _textureToCubemap(texture: Texture): void;
  _renderCube(target: WebGLCubeRenderTarget, lod: number, material: ShaderMaterial): void;
}

const INTEGRATION_SIZE = 16;
const INTEGRATION_LEVELS = 3;

export class EnvBaker {
  readonly pmrem: PMREMGenerator;
  private readonly p: PmremInternals;
  private readonly renderer: WebGLRenderer;
  private readonly samples: number;
  private targets: WebGLCubeRenderTarget[] = [];
  private front = 0;
  private stage = -1;
  private sliced = false;
  /** GPU work items done in the last tick (for stats). */
  lastWork = '';

  constructor(renderer: WebGLRenderer, ggxSamples: number) {
    this.renderer = renderer;
    this.pmrem = new PMREMGenerator(renderer);
    this.p = this.pmrem as unknown as PmremInternals;
    this.samples = ggxSamples;
  }

  get texture(): Texture | null {
    return this.targets.length ? this.targets[this.front].texture : null;
  }

  get busy(): boolean {
    return this.stage >= 0;
  }

  /** Synchronous full bake (first frame / after a jump). */
  bakeNow(source: WebGLCubeRenderTarget): Texture {
    if (!this.targets.length) {
      const t = this.pmrem.fromCubemap(source.texture);
      this.targets.push(t as WebGLCubeRenderTarget);
      this.initSlicing();
      return t.texture;
    }
    this.stage = -1;
    if (!this.sliced) {
      this.pmrem.fromCubemap(source.texture, this.targets[this.front]);
      return this.targets[this.front].texture;
    }
    const back = this.targets[1 - this.front];
    this.p._textureToCubemap(source.texture);
    const maxLod = back.texture.mipmaps.length - 1;
    for (let lod = 0; lod <= maxLod; lod++) this.filterLod(back, lod, maxLod);
    this.front = 1 - this.front;
    return this.targets[this.front].texture;
  }

  /** Start a background bake: captures `captureScene` with the cube camera (or uses its target as is if null). */
  start(captureScene: Scene | null, cubeCam: CubeCamera): void {
    if (captureScene) cubeCam.update(this.renderer, captureScene);
    if (!this.sliced) {
      this.bakeNow(cubeCam.renderTarget);
      return;
    }
    this.p._textureToCubemap(cubeCam.renderTarget.texture);
    this.stage = 0;
  }

  /** Advance the background bake by one mip level; returns the new texture when it completes. */
  tick(): Texture | null {
    if (this.stage < 0 || !this.sliced) return null;
    const back = this.targets[1 - this.front];
    const maxLod = back.texture.mipmaps.length - 1;
    // Rough levels are tiny: do the last integration levels together.
    if (this.stage >= maxLod - INTEGRATION_LEVELS + 1) {
      for (let lod = this.stage; lod <= maxLod; lod++) this.filterLod(back, lod, maxLod);
      this.lastWork = `lod ${this.stage}-${maxLod}`;
      this.stage = -1;
      this.front = 1 - this.front;
      return this.targets[this.front].texture;
    }
    this.filterLod(back, this.stage, maxLod);
    this.lastWork = `lod ${this.stage}`;
    this.stage++;
    return null;
  }

  private initSlicing(): void {
    const p = this.p;
    if (!p._ggxMaterial || !p._integrationMaterial || typeof p._renderCube !== 'function' || typeof p._allocateTarget !== 'function' || typeof p._textureToCubemap !== 'function') return;
    // Fewer GGX samples (lod bias below compensates).
    const ggx = p._ggxMaterial;
    const fs = ggx.fragmentShader.replace(/#define GGX_SAMPLES \d+u/, `#define GGX_SAMPLES ${this.samples}u`);
    if (fs === ggx.fragmentShader && this.samples !== 256) return;
    ggx.fragmentShader = fs;
    ggx.needsUpdate = true;
    this.targets.push(p._allocateTarget());
    this.sliced = true;
  }

  private filterLod(target: WebGLCubeRenderTarget, lod: number, maxLod: number): void {
    const p = this.p;
    const size = p._cubeSize;
    const ggx = p._ggxMaterial!;
    const integ = p._integrationMaterial!;
    const src = p._sourceTarget!.texture;
    ggx.uniforms.envMap.value = src;
    integ.uniforms.envMap.value = src;
    integ.uniforms.sourceLod.value = Math.log2(size / INTEGRATION_SIZE);
    // Same mapping as PMREMGenerator.lodToRoughness (r187).
    const roughness = maxLod > 0 ? 1 - Math.sqrt(1 - lod / maxLod) : 0;
    if (lod > maxLod - INTEGRATION_LEVELS) {
      integ.uniforms.roughness.value = roughness;
      p._renderCube(target, lod, integ);
    } else {
      const lodBias = roughness > 0 ? Math.log2(size) + 0.5 * Math.log2(6 / (this.samples * Math.pow(roughness, 4))) + 0.5 : 0;
      ggx.uniforms.roughness.value = roughness;
      ggx.uniforms.lodBias.value = lodBias;
      p._renderCube(target, lod, ggx);
    }
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
    this.pmrem.dispose();
  }
}
