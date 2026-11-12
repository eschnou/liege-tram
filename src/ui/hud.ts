import type { SimEvent } from '../core/contracts.ts';
import './base.css';
import './hud.css';
import { bindAttr, bindClass, bindData, bindText, bindVar, h, html, ref } from './dom.ts';
import { DOOR_FR, WEATHER_FR, WIPER_FR, distanceParts, fmt0, fmt1, signed1, signed2 } from './format.ts';
import { ICON } from './icons.ts';
import { createHelp } from './help.ts';
import { createToasts, describeEvent } from './toasts.ts';
import type { HelpBinding, Hud, HudLayout, HudOptions, HudSchedule, HudView } from './types.ts';

const GAUGE_MAX = 80; // km/h at the end of the arc
const CX = 120;
const CY = 120;
const R = 100;
const A0 = 135; // degrees, SVG convention (clockwise from +x)
const SWEEP = 270;
const AID_RANGE = 150; // m: stopping aid appears inside this distance
const SERVICE_DECEL = 1.3; // m/s², Urbos service braking, for the "predicted stop" marker

const pt = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)] as const;
};
const ARC = (() => {
  const [x0, y0] = pt(A0, R);
  const [x1, y1] = pt(A0 + SWEEP, R);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
})();
const ARC_LEN = (R * SWEEP * Math.PI) / 180;

function gaugeTicks(): string {
  let s = '';
  for (let v = 0; v <= GAUGE_MAX; v += 10) {
    const a = A0 + (SWEEP * v) / GAUGE_MAX;
    const major = v % 20 === 0;
    const [x0, y0] = pt(a, R - 8);
    const [x1, y1] = pt(a, R - (major ? 15 : 12));
    s += `<line class="g-tick${major ? ' major' : ''}" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>`;
    if (major) {
      const [tx, ty] = pt(a, R - 27);
      s += `<text class="g-lbl" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}">${v}</text>`;
    }
  }
  return s;
}

/** Position 0..1 on the stopping ruler for a distance-to-go (square-root scale: the last metres get room). */
const aidPos = (d: number) => 1 - Math.sqrt(Math.min(Math.max(d, 0), AID_RANGE) / AID_RANGE);

const AID_TICKS = [100, 50, 20, 10, 5, 0];

const TEMPLATE = `
<div class="lt-hud lt-ui">
  <div class="lt-top">
    <div class="lt-line lt-glass">
      <div class="lt-badge" data-ref="badge">T1</div>
      <div class="lt-line-txt">
        <div class="lt-cap"><span data-ref="lineName">Ligne T1</span> · direction<span class="lt-modetag" data-ref="modeTag" hidden>Balade</span></div>
        <div class="lt-dest" data-ref="dest"></div>
      </div>
      <ol class="lt-tt" data-ref="tt" hidden></ol>
    </div>

    <div class="lt-next lt-glass is-none" data-ref="next">
      <div class="lt-next-cap lt-cap">${ICON.pin}<span>Prochain arrêt</span></div>
      <div class="lt-next-none">Terminus — aucun arrêt à venir</div>
      <div class="lt-next-head"><div class="lt-next-name" data-ref="stName"></div><div class="lt-next-dist"><span data-ref="stDist"></span><small data-ref="stUnit"></small></div></div>
      <div class="lt-sched" data-ref="sched" hidden><span class="lt-sched-txt" data-ref="schedTxt"></span><span class="lt-dev" data-ref="dev" data-k="ok"></span></div>
      <div class="lt-aid" data-ref="aid" hidden data-state="idle">
        <div class="aid-ruler">
          <div class="aid-rail"></div><div class="aid-zone"></div>
          ${AID_TICKS.map((d) => `<div class="aid-tick" style="left:${(aidPos(d) * 100).toFixed(2)}%"><span>${d}</span></div>`).join('')}
          <div class="aid-pred" data-ref="aidPred"></div>
          <div class="aid-tram" data-ref="aidTram"></div>
        </div>
        <div class="aid-msg" data-ref="aidMsg"></div>
      </div>
    </div>

    <div class="lt-clock lt-glass">
      <div class="lt-time" data-ref="clock">--:--</div>
      <div class="lt-wx"><div class="lt-wx-row"><span data-ref="wxIcon"></span><span data-ref="wxName"></span></div></div>
      <div class="lt-fps" data-ref="fps" hidden></div>
    </div>
  </div>

  <div class="lt-toasts" data-ref="toasts"></div>

  <div class="lt-bottom">
    <div class="lt-lever lt-glass lt-panel" data-ref="lever">
      <div class="lv-col">
        <div class="lv-end lv-trac-cap">TRACTION</div>
        <div class="lv-bar">
          <div class="lv-track"><div class="lv-fill lv-trac"></div><div class="lv-fill lv-brk"></div></div>
          ${[0.25, 0.5, 0.75, 1]
            .flatMap((f) => [50 - f * 50, 50 + f * 50].flatMap((y) => [`<div class="lv-notch l" style="top:${y}%"></div>`, `<div class="lv-notch r" style="top:${y}%"></div>`]))
            .join('')}
          <div class="lv-zero"></div>
          <div class="lv-knob"></div>
        </div>
        <div class="lv-end lv-brk-cap">FREIN</div>
      </div>
      <div class="lv-info">
        <div>
          <div class="lt-cap">Manipulateur</div>
          <div class="lv-state" data-ref="lvState"><b data-ref="lvVal">0\u202F%</b><span data-ref="lvSub">Point mort</span></div>
        </div>
        <div class="lv-rows">
          <div class="lv-row"><span class="lt-cap" data-ref="effortCap">Effort moteur</span><b data-ref="effort">0 kN</b></div>
          <div class="lv-load"><i></i><u></u></div>
          <div class="lv-row"><span class="lt-cap">Frein méca.</span><b data-ref="brakeF">0 kN</b></div>
          <div class="lv-row"><span class="lt-cap">Accélération</span><b data-ref="accel">0,00 m/s²</b></div>
        </div>
      </div>
    </div>

    <div class="lt-centre">
      <div class="lt-warns" data-ref="warns">
        <div class="lt-warn red solid blink" data-w="emergency">${ICON.stop}<span>FREIN D’URGENCE</span></div>
        <div class="lt-warn red" data-w="over">${ICON.alert}<span data-ref="overTxt">SURVITESSE</span></div>
        <div class="lt-warn blink" data-w="vig1">${ICON.eye}<span>VEILLE — maintenez la commande</span></div>
        <div class="lt-warn red solid blink" data-w="vig2">${ICON.eye}<span>FREINAGE DE VEILLE</span></div>
        <div class="lt-warn" data-w="doorsInterlock">${ICON.alert}<span>Traction coupée — portes non verrouillées</span></div>
        <div class="lt-warn red" data-w="noPower">${ICON.battery}<span data-ref="noPowerTxt">Batterie vide — plus de traction</span></div>
        <div class="lt-warn" data-w="noLine">${ICON.pantograph}<span data-ref="noLineTxt">Pantographe levé hors caténaire</span></div>
        <div class="lt-warn" data-w="battLow">${ICON.battery}<span data-ref="battLowTxt">Batterie faible</span></div>
        <div class="lt-warn" data-w="neutral">${ICON.alert}<span>Inverseur au neutre</span></div>
        <div class="lt-warn" data-w="slip">${ICON.alert}<span>Patinage</span></div>
        <div class="lt-warn" data-w="track">${ICON.magnet}<span>Frein magnétique</span></div>
        <div class="lt-warn" data-w="sand">${ICON.sand}<span>Sablage</span></div>
      </div>
      <div class="lt-gauge" data-ref="gauge" data-state="ok">
        <svg viewBox="0 0 240 206" aria-hidden="true">
          <path class="g-track" d="${ARC}"/>
          <path class="g-zone" d="${ARC}" data-ref="zone" stroke-dasharray="0 ${ARC_LEN} ${ARC_LEN}"/>
          ${gaugeTicks()}
          <path class="g-value" d="${ARC}" data-ref="val" stroke-dasharray="${ARC_LEN.toFixed(2)} ${ARC_LEN.toFixed(2)}" stroke-dashoffset="${ARC_LEN.toFixed(2)}"/>
          <g data-ref="limMark" transform="rotate(${A0} ${CX} ${CY})">
            <line class="g-limit-bar" x1="${CX + R - 9}" y1="${CY}" x2="${CX + R + 9}" y2="${CY}"/>
            <path class="g-limit-tri" d="M${CX + R + 15} ${CY - 6}L${CX + R + 15} ${CY + 6}L${CX + R + 8} ${CY}Z"/>
          </g>
        </svg>
        <div class="lt-gauge-mid"><div class="lt-speed" data-ref="speed">0</div><div class="lt-unit">km/h</div></div>
        <div class="lt-limit-wrap"><div class="lt-roundel" data-ref="limit">–</div></div>
      </div>
    </div>

    <div class="lt-status lt-glass lt-panel">
      <div class="st-doors">
        <div class="lt-door" data-ref="doorL" data-state="closed"><svg viewBox="0 0 28 22"><rect class="leaf-l" x="3" y="2" width="11" height="18" rx="1.5"/><rect class="leaf-r" x="14" y="2" width="11" height="18" rx="1.5"/></svg><div class="dtxt"><span class="dside">Gauche</span><span class="dstate" data-ref="doorLTxt">Fermées</span></div></div>
        <div class="lt-door" data-ref="doorR" data-state="closed"><svg viewBox="0 0 28 22"><rect class="leaf-l" x="3" y="2" width="11" height="18" rx="1.5"/><rect class="leaf-r" x="14" y="2" width="11" height="18" rx="1.5"/></svg><div class="dtxt"><span class="dside">Droite</span><span class="dstate" data-ref="doorRTxt">Fermées</span></div></div>
      </div>
      <div class="st-line"><span class="lbl">${ICON.pantograph}Pantographe</span><span class="st-val off" data-ref="panto">Baissé</span></div>
      <div class="st-line"><span class="lbl">${ICON.battery}Alimentation</span><span class="st-val ok" data-ref="psrc">Ligne</span></div>
      <div class="st-batt" data-ref="batt" data-level="ok" style="--soc: 1"><span class="bar"><i></i></span><b data-ref="battTxt">100 %</b></div>
      <div class="st-line"><span class="lbl">Sens de marche</span><span class="seg3" data-ref="rev" data-pos="neutral"><span>AR</span><span>N</span><span>AV</span></span></div>
      <div class="st-line"><span class="lbl">Clignotants</span><span class="st-sig" data-ref="sig" data-ind="off"><span class="ind-l">${ICON.arrowL}</span><span class="ind-h">${ICON.alert}</span><span class="ind-r">${ICON.arrowR}</span></span></div>
      <div class="st-hr"></div>
      <div class="st-eq">
        <div class="eq" data-ref="eqHead">${ICON.headlight}<span data-ref="eqHeadTxt">Phares</span></div>
        <div class="eq" data-ref="eqWiper">${ICON.wiper}<span data-ref="eqWiperTxt">Essuie</span></div>
        <div class="eq" data-ref="eqCab">${ICON.bulb}<span>Cabine</span></div>
        <div class="eq" data-ref="eqSaloon">${ICON.saloon}<span>Salon</span></div>
      </div>
    </div>
  </div>
  <div class="lt-hint"><kbd>H</kbd> aide · <kbd>Échap</kbd> menu</div>
</div>`;

const WEATHER_ICON: Record<string, keyof typeof ICON> = {
  clear: 'sun', partlyCloudy: 'partlyCloudy', overcast: 'overcast', drizzle: 'drizzle', rain: 'rain', storm: 'storm', fog: 'fog', snow: 'snow',
};

export function createHud(root: HTMLElement, opts: HudOptions = {}): Hud {
  const el = html<HTMLElement>(TEMPLATE);
  root.append(el);
  const r = <T extends Element = HTMLElement>(n: string) => ref<T>(el, n);

  // ── static references and cached binders ──
  const toasts = createToasts(r('toasts'));
  const help = createHelp(root, () => {
    help.show(false);
    opts.onHelpClose?.();
  });

  const setBadge = bindText(r('badge'));
  const setLineName = bindText(r('lineName'));
  const setDest = bindText(r('dest'));
  const modeTag = r('modeTag');
  let lastMode = '';

  const nextEl = r('next');
  const nextNone = bindClass(nextEl, 'is-none');
  const nextNear = bindClass(nextEl, 'is-near');
  const setStName = bindText(r('stName'));
  const setStDist = bindText(r('stDist'));
  const setStUnit = bindText(r('stUnit'));
  const aid = r('aid');
  const aidState = bindData(aid, 'state');
  const setAidMsg = bindText(r('aidMsg'));
  const aidTram = r('aidTram');
  const aidPred = r('aidPred');
  let lastAidTramLeft = '';
  let lastAidPredLeft = '';

  const setClock = bindText(r('clock'));
  const wxIcon = r('wxIcon');
  let lastWx = '';
  const setWxName = bindText(r('wxName'));
  const fpsEl = r('fps');
  const setFps = bindText(fpsEl);

  const lever = r('lever');
  const setPos = bindVar(lever, '--pos', 0.004);
  const setLoad = bindVar(lever, '--load', 0.01);
  const setLvVal = bindText(r('lvVal'));
  const setLvSub = bindText(r('lvSub'));
  const setEffortCap = bindText(r('effortCap'));
  const lvStateEl = r('lvState');
  const lvStateK = bindData(lvStateEl, 'k');
  const setEffort = bindText(r('effort'));
  const setBrakeF = bindText(r('brakeF'));
  const setAccel = bindText(r('accel'));

  const gauge = r('gauge');
  const gaugeState = bindData(gauge, 'state');
  const setSpeed = bindText(r('speed'));
  const val = r<SVGPathElement>('val');
  const setValOffset = bindAttr(val, 'stroke-dashoffset');
  const zone = r<SVGPathElement>('zone');
  const setZoneDash = bindAttr(zone, 'stroke-dasharray');
  const limMark = r<SVGGElement>('limMark');
  const setLimRot = bindAttr(limMark, 'transform');
  const setLimDisplay = bindAttr(limMark, 'display');
  const limitEl = r('limit');
  const setLimit = bindText(limitEl);
  const limLen = bindData(limitEl, 'len');
  const limNone = bindClass(limitEl, 'none');
  const setOverTxt = bindText(r('overTxt'));
  const setNoLineTxt = bindText(r('noLineTxt'));
  const setBattLowTxt = bindText(r('battLowTxt'));
  const psrcEl = r('psrc');
  const setPsrc = bindText(psrcEl);
  let lastPsrcCls = '';
  const battEl = r('batt');
  const setSoc = bindVar(battEl, '--soc', 0.005);
  const battLevel = bindData(battEl, 'level');
  const setBattTxt = bindText(r('battTxt'));

  const warn: Record<string, (on: boolean) => void> = {};
  for (const w of el.querySelectorAll<HTMLElement>('[data-w]')) warn[w.dataset.w!] = bindClass(w, 'on');

  const doorL = r('doorL');
  const doorR = r('doorR');
  const doorLState = bindData(doorL, 'state');
  const doorRState = bindData(doorR, 'state');
  const doorLOpen = bindVar(doorL, '--open', 0.02);
  const doorROpen = bindVar(doorR, '--open', 0.02);
  const setDoorLTxt = bindText(r('doorLTxt'));
  const setDoorRTxt = bindText(r('doorRTxt'));
  const pantoEl = r('panto');
  const setPanto = bindText(pantoEl);
  let lastPantoCls = '';
  const rev = bindData(r('rev'), 'pos');
  const sig = bindData(r('sig'), 'ind');
  const eqHead = bindClass(r('eqHead'), 'on');
  const eqHeadMain = bindClass(r('eqHead'), 'main');
  const setEqHeadTxt = bindText(r('eqHeadTxt'));
  const eqWiper = bindClass(r('eqWiper'), 'on');
  const setEqWiperTxt = bindText(r('eqWiperTxt'));
  const eqCab = bindClass(r('eqCab'), 'on');
  const eqSaloon = bindClass(r('eqSaloon'), 'on');

  // ── timetable ──
  const schedEl = r('sched');
  const setSchedTxt = bindText(r('schedTxt'));
  const devEl = r('dev');
  const setDevTxt = bindText(devEl);
  const devK = bindData(devEl, 'k');
  const schedK = bindData(schedEl, 'k');
  const ttEl = r('tt');
  let lastTt = '';
  const mmss = (sec: number) => {
    const t = Math.max(0, Math.round(Math.abs(sec)));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  function updateSchedule(sc: HudSchedule | undefined, hasStop: boolean): void {
    schedEl.hidden = !sc || !hasStop;
    if (!sc || !hasStop) {
      ttEl.hidden = true;
      return;
    }
    if (sc.atPlatform) {
      switch (sc.departBlocker) {
        case 'none':
          setSchedTxt(sc.doorsOpen ? 'Départ ! Fermez les portes' : 'Départ !');
          schedK('go');
          break;
        case 'doors':
          setSchedTxt(sc.doorsOpen ? 'Échange voyageurs en cours' : 'Libérez les portes côté quai');
          schedK('wait');
          break;
        case 'exchange':
          setSchedTxt('Échange voyageurs en cours');
          schedK('wait');
          break;
        case 'minDwell':
          setSchedTxt(`Portes ouvertes encore ${mmss(Math.ceil(sc.minDwellRemaining))}`);
          schedK('wait');
          break;
        default:
          setSchedTxt(`Départ dans ${mmss(Math.ceil(sc.departureIn))} · ${sc.departureClock}`);
          schedK(sc.departureIn < 10 ? 'soon' : 'wait');
      }
    } else {
      setSchedTxt(sc.arrivalIn >= 0 ? `Arrivée prévue dans ${mmss(sc.arrivalIn)} · ${sc.arrivalClock}` : `Arrivée prévue à ${sc.arrivalClock}`);
      schedK('run');
    }
    const d = sc.deviation;
    if (sc.punctual) {
      setDevTxt('à l’heure');
      devK('ok');
    } else if (d > 0) {
      setDevTxt(`+${mmss(d)} retard`);
      devK('late');
    } else {
      setDevTxt(`${mmss(d)} d’avance`);
      devK('early');
    }
    const key = sc.upcoming.map((u) => u.name + u.clock).join('|');
    if (key !== lastTt) {
      lastTt = key;
      ttEl.textContent = '';
      for (const u of sc.upcoming) {
        const li = document.createElement('li');
        const n = document.createElement('span');
        n.textContent = u.name;
        const c = document.createElement('b');
        c.textContent = u.clock;
        li.append(n, c);
        ttEl.append(li);
      }
    }
    ttEl.hidden = sc.upcoming.length === 0;
  }

  let layout: HudLayout = 'full';
  el.dataset.layout = layout;

  const setMode = (m: 'drive' | 'ride') => {
    if (m === lastMode) return;
    lastMode = m;
    modeTag.hidden = m !== 'ride';
    modeTag.textContent = 'Balade automatique';
  };

  function update(v: HudView): void {
    const t = v.tram;
    const c = v.controls;

    // line / header
    setLineName(v.lineName);
    setBadge(v.lineName.split(/\s+/).pop() ?? v.lineName);
    setDest(v.destination);
    setMode(v.mode);
    setClock(v.clock);
    if (v.env.weather !== lastWx) {
      lastWx = v.env.weather;
      wxIcon.innerHTML = ICON[WEATHER_ICON[v.env.weather] ?? 'sun'];
    }
    setWxName(WEATHER_FR[v.env.weather]);
    if (v.fps !== undefined) {
      fpsEl.hidden = false;
      setFps(`${fmt0(v.fps)} fps`);
    } else fpsEl.hidden = true;

    // speed + limit
    const kmh = Math.abs(t.v) * 3.6;
    const lim = Math.round(v.speedLimitKmh);
    const over = lim > 0 && kmh > lim + 1;
    const near = lim > 0 && !over && kmh > lim - 0.5 && kmh > 5;
    setSpeed(fmt0(kmh));
    const frac = Math.min(kmh / GAUGE_MAX, 1);
    setValOffset((ARC_LEN * (1 - Math.round(frac * 400) / 400)).toFixed(1));
    gaugeState(over ? 'over' : near ? 'near' : 'ok');
    if (lim > 0) {
      const lf = Math.min(lim / GAUGE_MAX, 1);
      setLimDisplay('inline');
      setLimRot(`rotate(${(A0 + SWEEP * lf).toFixed(1)} ${CX} ${CY})`);
      setZoneDash(`0 ${(ARC_LEN * lf).toFixed(1)} ${ARC_LEN.toFixed(1)}`);
      setLimit(String(lim));
      limLen(String(String(lim).length));
      limNone(false);
    } else {
      setLimDisplay('none');
      setZoneDash(`0 ${ARC_LEN.toFixed(1)} ${ARC_LEN.toFixed(1)}`);
      setLimit('–');
      limLen('1');
      limNone(true);
    }

    // master controller
    const m = c.master;
    setPos(m);
    setLoad(t.motorLoad);
    if (m > 0.015) {
      setLvVal(`${fmt0(m * 100)}\u202F%`);
      setLvSub('Traction');
      lvStateK('trac');
    } else if (m < -0.015) {
      setLvVal(`${fmt0(-m * 100)}\u202F%`);
      setLvSub(m < -0.985 ? 'Frein maximal' : 'Frein de service');
      lvStateK('brk');
    } else {
      setLvVal('0\u202F%');
      setLvSub('Point mort');
      lvStateK('');
    }
    const kn = t.tractionForce / 1000;
    setEffort(`${Math.abs(kn) < 0.5 ? '0' : signed1(kn).replace(/,0$/, '')}\u202FkN`);
    setEffortCap(kn < -0.5 ? 'Régénération' : 'Effort moteur');
    setBrakeF(`${fmt0(t.brakeForce / 1000)} kN`);
    setAccel(`${signed2(t.a)} m/s²`);

    // next stop + stopping aid
    const ns = v.nextStation;
    nextNone(!ns);
    if (ns) {
      setStName(ns.name);
      const d = ns.distance;
      { const [n, u] = distanceParts(d); setStDist(n); setStUnit(u); }
      nextNear(d < 100);
      const showAid = d <= AID_RANGE && d > -15;
      aid.hidden = !showAid;
      if (showAid) {
        const vms = Math.abs(t.v);
        const brakeDist = (vms * vms) / (2 * SERVICE_DECEL);
        const slack = d - brakeDist;
        const tramLeft = `${(aidPos(d) * 100).toFixed(1)}%`;
        const predLeft = `${(aidPos(slack) * 100).toFixed(1)}%`;
        if (tramLeft !== lastAidTramLeft) {
          lastAidTramLeft = tramLeft;
          aidTram.style.left = tramLeft;
        }
        if (predLeft !== lastAidPredLeft) {
          lastAidPredLeft = predLeft;
          aidPred.style.left = predLeft;
        }
        if (vms < 0.4) {
          aidState(Math.abs(d) < 2 ? 'ok' : d < 0 ? 'late' : 'early');
          setAidMsg(Math.abs(d) < 0.05 ? 'À l’arrêt, sur le repère' : `À l’arrêt — ${fmt1(Math.abs(d))} m ${d < 0 ? 'au-delà du' : 'avant le'} repère`);
        } else if (slack < -1.5) {
          aidState('late');
          setAidMsg(`Freinez maintenant — dépassement de ${fmt0(-slack)} m prévu`);
        } else if (slack <= 4) {
          aidState('ok');
          setAidMsg('Freinage idéal : arrêt prévu sur le repère');
        } else {
          aidState('early');
          setAidMsg(`Arrêt prévu ${fmt0(slack)} m avant le repère`);
        }
      }
    } else aid.hidden = true;
    updateSchedule(v.schedule, !!ns);

    // warnings
    warn.emergency(t.emergencyApplied);
    warn.vig1(t.vigilance === 1);
    warn.vig2(t.vigilance === 2);
    warn.over(over);
    if (over) setOverTxt(`SURVITESSE +${fmt0(kmh - lim)} km/h`);
    const wantsTraction = c.master > 0.05;
    warn.doorsInterlock(!t.doorsLocked && wantsTraction);
    // power: battery empty = no traction; raised arm without wire; low charge on battery
    warn.noPower(t.powerSource === 'none' && (wantsTraction || kmh < 0.5));
    warn.noLine(t.pantograph >= 0.98 && t.lineVoltage < 100 && c.pantographUp && t.powerSource !== 'line');
    warn.battLow(t.powerSource === 'battery' && t.battery < 0.2);
    if (t.powerSource === 'battery' && t.battery < 0.2) setBattLowTxt(`Batterie faible · ${fmt0(t.battery * 100)} %`);
    warn.neutral(c.reverser === 0 && wantsTraction);
    warn.slip(t.slip > 0.2);
    warn.track(t.trackBrakeApplied);
    warn.sand(t.sanding);

    // doors
    doorLState(t.doorsLeft.phase);
    doorRState(t.doorsRight.phase);
    doorLOpen(t.doorsLeft.open);
    doorROpen(t.doorsRight.open);
    setDoorLTxt(DOOR_FR[t.doorsLeft.phase]);
    setDoorRTxt(DOOR_FR[t.doorsRight.phase]);

    // pantograph / line
    let pt: string, pc: string;
    if (t.pantograph < 0.02) {
      pt = 'Baissé';
      pc = 'off';
    } else if (t.pantograph < 0.98) {
      pt = c.pantographUp ? 'Levée…' : 'Baissée…';
      pc = 'warn';
    } else if (t.lineVoltage < 100) {
      pt = 'Levé · hors caténaire';
      pc = 'warn';
    } else {
      pt = `Levé · ${fmt0(t.lineVoltage)} V`;
      pc = 'ok';
    }
    setPanto(pt);
    if (pc !== lastPantoCls) {
      lastPantoCls = pc;
      pantoEl.className = `st-val ${pc}`;
    }

    // power source and traction battery
    const src = t.powerSource;
    setPsrc(src === 'line' ? `Ligne · ${fmt0(t.lineVoltage)} V` : src === 'battery' ? 'Batterie' : 'Aucune');
    const sc = src === 'line' ? 'ok' : src === 'battery' ? 'warn' : 'bad';
    if (sc !== lastPsrcCls) {
      lastPsrcCls = sc;
      psrcEl.className = `st-val ${sc}`;
    }
    setSoc(t.battery);
    setBattTxt(`${fmt0(t.battery * 100)} %`);
    battLevel(t.battery < 0.1 ? 'crit' : t.battery < 0.25 ? 'low' : 'ok');

    rev(c.reverser > 0 ? 'fwd' : c.reverser < 0 ? 'rev' : 'neutral');
    sig(c.indicators === 2 ? 'hazard' : c.indicators === 1 ? 'right' : c.indicators === -1 ? 'left' : 'off');
    eqHead(c.headlights > 0);
    eqHeadMain(c.headlights === 2);
    setEqHeadTxt(c.headlights === 0 ? 'Phares' : c.headlights === 1 ? 'Code' : 'Route');
    eqWiper(c.wiper > 0);
    setEqWiperTxt(c.wiper === 0 ? 'Essuie' : WIPER_FR[c.wiper]);
    eqCab(c.cabLight);
    eqSaloon(c.saloonLights);
  }

  return {
    update,
    notify(e: SimEvent) {
      const s = describeEvent(e);
      if (s) toasts.push(s);
    },
    showHelp: (b) => help.show(b),
    isHelpOpen: () => help.isOpen(),
    setBindings: (b: readonly HelpBinding[]) => help.setBindings(b),
    setVisible(v) {
      el.classList.toggle('is-hidden', !v);
    },
    setLayout(l) {
      if (l === layout) return;
      layout = l;
      el.dataset.layout = l;
    },
    get layout() {
      return layout;
    },
    dispose() {
      toasts.clear();
      help.dispose();
      el.remove();
    },
  };
}
