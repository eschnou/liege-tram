/**
 * Minimal harness for dev/*.html sandbox pages: renderer + scene + camera + orbit controls + loop.
 * OWNED BY THE ORCHESTRATOR. Sandboxes exist so each module can be seen and screenshotted alone.
 */
import { ACESFilmicToneMapping, Clock, PCFSoftShadowMap, PerspectiveCamera, Scene, SRGBColorSpace, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { qualityFromUrl, type RenderContext } from './context.ts';

export interface Sandbox extends RenderContext {
  controls: OrbitControls;
  /** Register a per-frame callback (dt seconds, clamped to 0.1). */
  onFrame(fn: (dt: number, t: number) => void): void;
}

export function createSandbox(opts: { cameraPos?: [number, number, number]; target?: [number, number, number]; fov?: number } = {}): Sandbox {
  const quality = qualityFromUrl();
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality.pixelRatioCap));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = PCFSoftShadowMap;
  document.body.style.margin = '0';
  document.body.style.overflow = 'hidden';
  document.body.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(opts.fov ?? 60, innerWidth / innerHeight, 0.1, 8000);
  camera.position.set(...(opts.cameraPos ?? [20, 12, 30]));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...(opts.target ?? [0, 1.5, 0]));
  controls.update();

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  const fns: ((dt: number, t: number) => void)[] = [];
  const clock = new Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    for (const fn of fns) fn(dt, clock.elapsedTime);
    controls.update();
    renderer.render(scene, camera);
  });

  const sb: Sandbox = { renderer, scene, camera, quality, controls, onFrame: (fn) => void fns.push(fn) };
  // Exposed for tools/shot.mjs --eval (move camera, set time of day, etc.).
  (globalThis as Record<string, unknown>).sandbox = sb;
  return sb;
}
