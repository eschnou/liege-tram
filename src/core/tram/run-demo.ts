/**
 * Eyeball the vehicle dynamics: `node src/core/tram/run-demo.ts [adhesion=1] [passengers=90]`
 * Scripted run on a straight level track: power up, accelerate to 50 km/h, cruise, service-brake to a stop,
 * then an emergency stop from 50 km/h.
 */
import { EventBus } from '../events.ts';
import { makeStraightTrack } from '../track/fixtures.ts';
import { createTrackPath } from '../track/path.ts';
import { defaultControls } from './controls.ts';
import { Tram } from './tram.ts';
import { URBOS_LIEGE } from './spec.ts';

const adhesion = Number(process.argv[2] ?? 1);
const passengers = Number(process.argv[3] ?? 90);

const track = createTrackPath(makeStraightTrack(3000));
const bus = new EventBus();
const tram = new Tram(URBOS_LIEGE, track, bus, { passengers });
const env = { adhesion, wetness: adhesion < 1 ? 0.8 : 0 };
const c = defaultControls();
const st = tram.state;
const DT = 1 / 120;
let t = 0;
let nextPrint = 0;
let s0 = st.s;

bus.onAny((e) => {
  if (e.type === 'railJoint' || e.type === 'pointsClatter') return;
  console.log(`  [${t.toFixed(2)}s] event ${JSON.stringify(e)}`);
});

const header = ' t[s]  v[km/h]  a[m/s2]  dist[m]  F_trac[kN]  F_brk[kN]  load   slip  V_line  hold';
function row(): void {
  console.log(
    [
      t.toFixed(1).padStart(5),
      (st.v * 3.6).toFixed(1).padStart(8),
      st.a.toFixed(2).padStart(8),
      (st.s - s0).toFixed(1).padStart(8),
      (st.tractionForce / 1000).toFixed(1).padStart(11),
      (st.brakeForce / 1000).toFixed(1).padStart(10),
      st.motorLoad.toFixed(2).padStart(6),
      st.slip.toFixed(2).padStart(6),
      st.lineVoltage.toFixed(0).padStart(7),
      tram.aux.holdingBrake ? '  yes' : '   no',
    ].join(' '),
  );
}

function run(seconds: number, every = 1): void {
  const end = t + seconds;
  while (t < end - 1e-9) {
    tram.step(DT, c, env);
    t += DT;
    if (t >= nextPrint - 1e-9) {
      row();
      nextPrint += every;
    }
  }
}

console.log(`${URBOS_LIEGE.name}: mass ${(tram.totalMass / 1000).toFixed(1)} t (${passengers} pax), adhesion ${adhesion}`);
console.log(header);
c.deadman = true;
c.reverser = 1;
c.pantographUp = true;
console.log('-- pantograph up');
run(5);
console.log('-- full traction to 50 km/h');
c.master = 1;
let tStart = t;
let dStart = st.s;
while (st.v < 50 / 3.6 && t < 60) run(DT, 1);
console.log(`   0-50 km/h: ${(t - tStart).toFixed(1)} s, ${(st.s - dStart).toFixed(0)} m`);
c.master = 0.08; // hold roughly constant speed
console.log('-- cruise');
run(6);
console.log('-- service brake (master -1)');
c.master = -1;
tStart = t;
dStart = st.s;
while (Math.abs(st.v) > 0.01 && t < 120) run(DT, 1);
console.log(`   service stop from ~50 km/h: ${(t - tStart).toFixed(1)} s, ${(st.s - dStart).toFixed(0)} m`);
c.master = 0;
run(2);
console.log('-- again to 50 km/h, then emergency brake');
c.master = 1;
while (st.v < 50 / 3.6 && t < 120) run(DT, 5);
c.master = 0;
c.emergency = true;
tStart = t;
dStart = st.s;
nextPrint = t;
while (Math.abs(st.v) > 0.01 && t < 150) run(DT, 0.5);
console.log(`   emergency stop from ~50 km/h: ${(t - tStart).toFixed(1)} s, ${(st.s - dStart).toFixed(0)} m`);
