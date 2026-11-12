/**
 * Animation clips baked for the crowd. Every output clip exists for the female and male skeleton classes (children
 * use the class of their sex, retargeted by rotation). Sources are Microsoft Rocketbox motion-capture clips
 * (Assets/Animations, MIT); a few are composed offline from them (arm overrides on top of a walk, authored poses).
 *
 * `src` names a clip file without the `m_` / `f_` prefix; `loop` clips are made seamless; `fps` is the bake rate.
 */
export interface ClipDef {
  name: string;
  /** source clip (without sex prefix), or null for a pose authored entirely in the bake */
  src: string | null;
  fps: number;
  loop: boolean;
  /** seconds of the source to use [from, to] (default: all) */
  range?: [number, number];
  /** compose: take these bones' local rotations from another clip (sampled at its own time, looped) */
  overlay?: { src: string; bones: 'armR' | 'armL' | 'arms' | 'upper'; at?: number };
  /** authored arm / leg poses applied after the source (see bake.ts `POSES`) */
  pose?: string;
  /** locomotion: phase 0 = left heel strike; the bake measures the stride and writes it into the manifest */
  gait?: boolean;
}

export const CLIPS: ClipDef[] = [
  { name: 'walk', src: 'walk_neutral_01', fps: 30, loop: true, gait: true },
  { name: 'walkFast', src: 'walk_fast_01', fps: 30, loop: true, gait: true },
  { name: 'walkSlow', src: 'walk_slow_01', fps: 30, loop: true, gait: true },
  { name: 'run', src: 'run_slow_01', fps: 30, loop: true, gait: true },
  { name: 'idle1', src: 'idle_neutral_01', fps: 15, loop: true },
  { name: 'idle2', src: 'idle_neutral_02', fps: 15, loop: true },
  { name: 'idle3', src: 'idle_look_around_01', fps: 15, loop: true },
  { name: 'phone', src: 'cell_phone_textmessage', fps: 15, loop: true, range: [2.5, 17] },
  { name: 'sit', src: 'sit_chair_idle_neutral_01', fps: 15, loop: true },
  { name: 'sit2', src: 'sit_chair_idle_look_around', fps: 15, loop: true },
  { name: 'umbrella', src: 'umbrella_idle_01', fps: 15, loop: true },
  // composed / authored
  { name: 'walkUmbrella', src: 'walk_neutral_01', fps: 30, loop: true, gait: true, overlay: { src: 'umbrella_idle_01', bones: 'armL', at: 2 } },
  { name: 'walkPhone', src: 'walk_slow_01', fps: 30, loop: true, gait: true, overlay: { src: 'cell_phone_textmessage', bones: 'upper', at: 6 } },
  { name: 'walkPush', src: 'walk_slow_01', fps: 30, loop: true, gait: true, pose: 'push' },
  { name: 'walkCase', src: 'walk_neutral_01', fps: 30, loop: true, gait: true, pose: 'suitcase' },
  { name: 'walkLeash', src: 'walk_neutral_01', fps: 30, loop: true, gait: true, pose: 'leash' },
  { name: 'rail', src: 'idle_neutral_02', fps: 15, loop: true, pose: 'rail' },
  { name: 'cycle', src: null, fps: 30, loop: true, pose: 'cycle' },
  { name: 'scooter', src: 'idle_neutral_01', fps: 15, loop: true, pose: 'scooter' },
  { name: 'wheel', src: 'sit_chair_idle_neutral_01', fps: 15, loop: true, pose: 'wheel' },
];

/** Every source file the bake needs, with sex prefix. */
export const SOURCE_CLIPS: string[] = (() => {
  const s = new Set<string>();
  for (const c of CLIPS) {
    for (const src of [c.src, c.overlay?.src]) if (src) for (const p of ['m_', 'f_']) s.add(p + src);
  }
  return [...s].sort();
})();
