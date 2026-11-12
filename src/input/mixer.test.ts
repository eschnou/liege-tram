import { describe, expect, it } from 'vitest';
import { createGamepadLogic } from './gamepad.ts';
import { createKeyboardLogic } from './keyboard.ts';
import { createKeyLabeler } from './labels.ts';
import { createMixer, createSourceFrame, defaultAssists } from './mixer.ts';
import { PAD } from './bindings.ts';

function setup(assists = { ...defaultAssists(), autoStart: false }) {
  const mixer = createMixer(assists, { rate: 1, detent: 0.3 });
  const kb = createKeyboardLogic();
  const pad = createGamepadLogic();
  const fk = createSourceFrame();
  const fp = createSourceFrame();
  const buttons = new Array(17).fill(0);
  const axes = [0, 0, 0, 0];
  const tick = (dt = 1 / 60) => {
    mixer.prepare(fk);
    mixer.prepare(fp);
    kb.fill(fk);
    pad.process({ buttons, axes }, dt, fp);
    return mixer.update(dt, [fk, fp]);
  };
  const run = (secs: number) => {
    let s = mixer.state;
    for (let t = 0; t < secs - 1e-9; t += 1 / 60) s = tick();
    return s;
  };
  return { mixer, kb, pad, buttons, axes, tick, run };
}

describe('keyboard source + mixer', () => {
  it('returns the same object every frame', () => {
    const { tick } = setup();
    expect(tick()).toBe(tick());
  });

  it('forward key moves the lever, and it stays after release', () => {
    const { kb, run, mixer } = setup();
    kb.keyDown('KeyW');
    run(0.5);
    kb.keyUp('KeyW');
    const s = run(1);
    expect(s.master).toBeCloseTo(0.5, 1);
    expect(mixer.lever.pos).toBeCloseTo(0.5, 1);
  });

  it('works with arrow keys and both keys held cancel out', () => {
    const { kb, run } = setup();
    kb.keyDown('ArrowDown');
    expect(run(0.3).master).toBeCloseTo(-0.3, 1);
    kb.keyDown('ArrowUp');
    const m = run(0.3).master;
    expect(m).toBeCloseTo(-0.3, 1);
  });

  it('coast now and full service brake', () => {
    const { kb, run } = setup();
    kb.keyDown('KeyW');
    run(0.6);
    kb.keyUp('KeyW');
    kb.keyDown('KeyX');
    expect(run(0.02).master).toBe(0);
    kb.keyUp('KeyX');
    kb.keyDown('KeyC');
    expect(run(0.02).master).toBe(-1);
  });

  it('momentary controls follow the key state', () => {
    const { kb, run } = setup();
    kb.keyDown('KeyE');
    kb.keyDown('KeyQ');
    kb.keyDown('Space');
    kb.keyDown('KeyZ');
    let s = run(0.05);
    expect([s.bell, s.horn, s.deadman, s.sand]).toEqual([true, true, true, true]);
    kb.keyUp('KeyE');
    kb.keyUp('Space');
    s = run(0.05);
    expect([s.bell, s.horn, s.deadman, s.sand]).toEqual([false, true, false, true]);
  });

  it('toggles and cycles, ignoring auto-repeat', () => {
    const { kb, run } = setup();
    kb.keyDown('KeyP');
    kb.keyDown('KeyP', true);
    expect(run(0.02).pantographUp).toBe(true);
    kb.keyUp('KeyP');
    for (let i = 0; i < 2; i++) {
      kb.keyDown('KeyU');
      run(0.02);
      kb.keyUp('KeyU');
    }
    expect(run(0.02).wiper).toBe(2);
    kb.keyDown('KeyR');
    expect(run(0.02).reverser).toBe(1);
    kb.keyUp('KeyR');
    kb.keyDown('KeyF');
    kb.keyUp('KeyF');
    kb.keyDown('KeyF');
    expect(run(0.02).reverser).toBe(-1);
  });

  it('indicators are exclusive; hazard overrides', () => {
    const { kb, run } = setup();
    const press = (c: string) => { kb.keyDown(c); run(0.02); kb.keyUp(c); };
    press('ArrowLeft');
    expect(run(0.02).indicators).toBe(-1);
    press('ArrowRight');
    expect(run(0.02).indicators).toBe(1);
    press('KeyK');
    expect(run(0.02).indicators).toBe(2);
    press('KeyK');
    expect(run(0.02).indicators).toBe(0);
  });

  it('doors: per-side release, simplified assist, close revokes release', () => {
    const { kb, run, mixer } = setup();
    const press = (c: string) => { kb.keyDown(c); run(0.02); kb.keyUp(c); };
    press('KeyA');
    expect(run(0.02).doorRelease).toBe('left');
    press('KeyD');
    expect(run(0.02).doorRelease).toBe('both');
    kb.keyDown('KeyG');
    expect(run(0.02).doorRelease).toBe('none');
    expect(mixer.state.doorClose).toBe(true);
    kb.keyUp('KeyG');
    mixer.assists.simplifiedDoors = true;
    press('KeyA');
    expect(run(0.02).doorRelease).toBe('both');
    press('KeyD');
    expect(run(0.02).doorRelease).toBe('none');
  });

  it('emergency brake latches and drops the lever to coast', () => {
    const { kb, run } = setup();
    kb.keyDown('KeyW');
    run(0.5);
    kb.keyUp('KeyW');
    kb.keyDown('Backspace');
    const s = run(0.02);
    kb.keyUp('Backspace');
    expect(s.emergency).toBe(true);
    expect(s.master).toBe(0);
    expect(run(1).emergency).toBe(true);
  });

  it('disabled input releases momentary controls but keeps Escape live', () => {
    const { kb } = setup();
    kb.keyDown('Space');
    kb.setEnabled(false);
    expect(kb.keyDown('KeyE')).toBe(false);
    expect(kb.keyDown('Escape')).toBe(true);
    const f = createSourceFrame();
    kb.fill(f);
    expect(f.deadman).toBe(false);
    expect(f.actions).toEqual([{ type: 'pause' }]);
  });

  it('only prevents default on bound keys', () => {
    const kb = createKeyboardLogic();
    expect(kb.keyDown('Space')).toBe(true);
    expect(kb.keyDown('KeyJ')).toBe(false);
  });

  it('camera selection and time-of-day repeat', () => {
    const kb = createKeyboardLogic();
    const f = createSourceFrame();
    kb.keyDown('Digit3');
    kb.keyDown('Period');
    kb.keyDown('Period', true);
    kb.keyDown('KeyV', true); // repeat ignored
    kb.fill(f);
    expect(f.actions).toEqual([
      { type: 'camera', op: 'select', index: 2 },
      { type: 'timeOfDay', dir: 1 },
      { type: 'timeOfDay', dir: 1 },
    ]);
  });
});

describe('gamepad source blending', () => {
  it('analogue triggers set the lever, spring back to coast on release', () => {
    const { buttons, run } = setup();
    buttons[PAD.RT] = 0.6;
    expect(run(1).master).toBeCloseTo(0.6, 2);
    buttons[PAD.RT] = 0;
    expect(run(1).master).toBe(0);
    buttons[PAD.LT] = 1;
    expect(run(1).master).toBe(-1);
  });

  it('an idle gamepad does not disturb a keyboard-set lever', () => {
    const { kb, run } = setup();
    kb.keyDown('KeyW');
    run(0.5);
    kb.keyUp('KeyW');
    expect(run(1).master).toBeCloseTo(0.5, 1);
  });

  it('keyboard and gamepad momentary controls are OR-ed, commands from both apply', () => {
    const { kb, buttons, run } = setup();
    buttons[PAD.X] = 1;
    kb.keyDown('KeyQ');
    let s = run(0.05);
    expect(s.bell && s.horn).toBe(true);
    buttons[PAD.RB] = 1; // door right
    s = run(0.05);
    expect(s.doorRelease).toBe('right');
    buttons[PAD.RB] = 0;
    run(0.05);
    buttons[PAD.RB] = 1; // second press toggles it off
    expect(run(0.05).doorRelease).toBe('none');
  });

  it('pad buttons emit camera and pause actions once per press', () => {
    const pad = createGamepadLogic();
    const f = createSourceFrame();
    const buttons = new Array(17).fill(0);
    buttons[PAD.R3] = 1;
    buttons[PAD.START] = 1;
    pad.process({ buttons, axes: [0, 0, 0, 0] }, 1 / 60, f);
    pad.process({ buttons, axes: [0, 0, 0, 0] }, 1 / 60, f);
    expect(f.actions).toEqual([{ type: 'camera', op: 'next' }, { type: 'pause' }]);
  });

  it('right stick emits look deltas with deadzone', () => {
    const pad = createGamepadLogic();
    const f = createSourceFrame();
    pad.process({ buttons: [], axes: [0, 0, 0.05, 0] }, 0.1, f);
    expect(f.actions).toHaveLength(0);
    pad.process({ buttons: [], axes: [0, 0, 1, 0] }, 0.1, f);
    expect(f.actions[0]).toMatchObject({ type: 'look' });
    expect((f.actions[0] as { dx: number }).dx).toBeCloseTo(70, 5);
  });

  it('a later source with an absolute target (XR hand) wins and can follow instantly', () => {
    const { mixer } = setup();
    const a = createSourceFrame();
    const xr = createSourceFrame();
    mixer.prepare(a);
    mixer.prepare(xr);
    a.leverRate = 1;
    xr.leverTarget = -0.7;
    xr.leverSlew = Infinity;
    xr.set.headlights = 2;
    const s = mixer.update(1 / 60, [a, xr]);
    expect(s.master).toBe(-0.7);
    expect(s.headlights).toBe(2);
  });
});

describe('assists', () => {
  it('auto-start raises the pantograph and selects forward; auto dead-man is always held', () => {
    const m = createMixer({ autoDeadman: true, autoStart: true, autoPantograph: true, simplifiedDoors: false });
    m.applyAssists();
    const f = createSourceFrame();
    m.prepare(f);
    const s = m.update(0.016, [f]);
    expect(s.pantographUp).toBe(true);
    expect(s.reverser).toBe(1);
    expect(s.deadman).toBe(true);
  });

  it('auto-pantograph follows the catenary feed, overrides manual toggles, and does nothing without a feed or when off', () => {
    const m = createMixer({ autoDeadman: false, autoStart: true, autoPantograph: true, simplifiedDoors: false });
    const frame = () => {
      const f = createSourceFrame();
      m.prepare(f);
      return m.update(0.016, [f]);
    };
    m.applyAssists();
    expect(frame().pantographUp).toBe(true); // no feed yet: auto-start raises it
    m.setCatenary(false);
    expect(frame().pantographUp).toBe(false);
    m.apply('pantographToggle'); // a manual raise off the wire is overridden
    expect(frame().pantographUp).toBe(false);
    m.setCatenary(true);
    expect(frame().pantographUp).toBe(true);
    m.apply('pantographToggle');
    expect(frame().pantographUp).toBe(true);
    m.setCatenary(undefined); // unknown: manual control again
    m.apply('pantographToggle');
    expect(frame().pantographUp).toBe(false);
    // starting on a catenary-free section: auto-start keeps the arm down
    m.setCatenary(false);
    m.reset();
    expect(m.state.pantographUp).toBe(false);
    m.assists.autoPantograph = false;
    m.setCatenary(true);
    m.apply('pantographToggle');
    expect(frame().pantographUp).toBe(true);
    m.setCatenary(false);
    expect(frame().pantographUp).toBe(true); // assist off: the feed is ignored
  });

  it('reset returns to a cold cab, then re-applies assists', () => {
    const m = createMixer({ autoDeadman: false, autoStart: false, autoPantograph: false, simplifiedDoors: false });
    m.apply('headlightsCycle');
    m.apply('pantographToggle');
    m.reset();
    expect(m.state.headlights).toBe(0);
    expect(m.state.pantographUp).toBe(false);
  });
});

describe('key labels', () => {
  it('uses the browser layout map when present', () => {
    const l = createKeyLabeler('en-US');
    l.setMap({ get: (c) => (c === 'KeyQ' ? 'a' : undefined) });
    expect(l.label('KeyQ')).toBe('A');
    expect(l.label('KeyW')).toBe('W');
  });
  it('falls back to AZERTY for French locales and QWERTY otherwise', () => {
    expect(createKeyLabeler('fr-BE').label('KeyQ')).toBe('A');
    expect(createKeyLabeler('en-GB').label('KeyQ')).toBe('Q');
    expect(createKeyLabeler('en-GB').label('Space')).toBe('Espace');
  });
});
