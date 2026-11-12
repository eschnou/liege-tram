/** Shared render-side context handed to every render module. OWNED BY THE ORCHESTRATOR. */
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { QualitySettings, QualityTier } from '../core/contracts.ts';

export interface RenderContext {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  quality: QualitySettings;
}

export const QUALITY: Record<QualityTier, QualitySettings> = {
  quest: { tier: 'quest', shadows: false, shadowMapSize: 1024, postProcessing: false, drawDistance: 600, density: 0.35, maxDynamicLights: 2, textureSize: 512, pixelRatioCap: 1 },
  low: { tier: 'low', shadows: true, shadowMapSize: 1024, postProcessing: false, drawDistance: 900, density: 0.5, maxDynamicLights: 4, textureSize: 1024, pixelRatioCap: 1 },
  medium: { tier: 'medium', shadows: true, shadowMapSize: 2048, postProcessing: true, drawDistance: 1500, density: 0.75, maxDynamicLights: 8, textureSize: 1024, pixelRatioCap: 1.5 },
  high: { tier: 'high', shadows: true, shadowMapSize: 2048, postProcessing: true, drawDistance: 2500, density: 1, maxDynamicLights: 12, textureSize: 2048, pixelRatioCap: 2 },
  ultra: { tier: 'ultra', shadows: true, shadowMapSize: 4096, postProcessing: true, drawDistance: 4000, density: 1, maxDynamicLights: 16, textureSize: 2048, pixelRatioCap: 2 },
};

export function qualityFromUrl(fallback: QualityTier = 'high'): QualitySettings {
  const q = new URLSearchParams(location.search).get('q') as QualityTier | null;
  return QUALITY[q && q in QUALITY ? q : fallback];
}
