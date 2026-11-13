#!/usr/bin/env python3
"""Teaser edit: picture cut to the music, title cards, sound design, mix, encode. Offline (no browser).

    python3 -I marketing/teaser/edit.py [audio] [video] [web] [poster]     (default: all, in that order)

Inputs  work/frames/<shot>/fNNNNN.jpg + events.json (capture.ts), work/cards/*.png (render-cards.ts),
        work/music-raw.mp3 (ElevenLabs cue, tools/audio-gen 'teaser') + work/music-analysis.json (analyze_music.py),
        public/assets/audio/** (beds, sfx, announcements of the simulator).
Outputs liege-tram-simulator-teaser.mp4 (1920×1080, 30 fps, H.264 + AAC), liege-tram-simulator-teaser-720p.mp4,
        poster.jpg, work/edl.json (cut list, text and sound cues with film times, for storyboard.md and the checks).
One heavy process at a time: Python composites frames and pipes them into a single ffmpeg.
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
W = os.path.join(HERE, 'work')
AUD = os.path.join(ROOT, 'public', 'assets', 'audio')
FPS, SR = 30, 48000
TOTAL = 90.0
NF = int(round(TOTAL * FPS))
OUT = os.path.join(HERE, 'liege-tram-simulator-teaser.mp4')

# ───────────────────────── music structure → cut points ─────────────────────────
# The cue (92 s) is edited, not regenerated: film starts 2.0 s in; 8 beats of the ambient intro are removed (raw 8.00 →
# 12.83, 1 s equal-power crossfade at film 6.0) so the pulse arrives 4.8 s earlier, and 8 steady beats of the build are
# played twice (raw 54.82 → 49.99 at film 47.99, beat-aligned, mid-section) so that the lift and the final hit keep their places.
MA = json.load(open(os.path.join(W, 'music-analysis.json')))
P = MA['period']  # 0.6037 s (99.4 BPM)
SPLICE1, SPLICE2 = 6.0, 47.99  # film times
def raw_of(t):
    """Raw cue time playing at film time t."""
    return t + 2.0 if t < SPLICE1 else (t + 6.83 if t < SPLICE2 else t + 2.0)
def films_of(r):
    """Film times at which raw cue time r plays (0, 1 or 2 of them)."""
    out = []
    if 2.0 <= r < 8.0: out.append(r - 2.0)
    if 12.83 <= r < 54.82 and r - 6.83 < SPLICE2: out.append(r - 6.83)
    if r >= 49.99: out.append(r - 2.0)
    return out
ONSETS = sorted(t for o in MA['onsets'] for t in films_of(o))
DROP = 19.226 - 6.83  # pulse enters (raw onset 19.226) → 12.40
STEP = 47.578 - 6.83  # step-up (raw 47.578) → 40.75
LIFT = 57.632 - 2.0  # big lift (raw onset 57.632) → 55.63
HIT = 86.425 - 2.0  # final impact (raw onset 86.425) → 84.43
M0 = 2.0

BEATS = sorted(t for b in MA['beats'] for t in films_of(b))

def snap(t, win=0.06):
    """Nearest analysed beat (phase-fitted grid, mapped through the splices), refined to an onset within ±win s."""
    bt = min(BEATS, key=lambda x: abs(x - t)) if abs(min(BEATS, key=lambda x: abs(x - t)) - t) < 0.35 else t
    c = min(ONSETS, key=lambda o: abs(o - bt))
    return c if abs(c - bt) <= win else bt

# shot: (id, film start, in-frame); each shot runs until the next one starts
CUTS = [
    ('s01-dawn-rails', 0.0, 0),
    ('s03-guillemins-doors', 5.50, None),  # ends on its last captured frame: warning beeps, doors close, gong 1 s before the drop
    ('g1-cab-depart', DROP, 5),  # gameplay: the cab and HUD as the player sees them; departure at shot frame 17
    ('s06-pantograph', snap(DROP + 10 * P), 25),
    ('g2-cab-meet', snap(DROP + 18 * P), 0),  # gameplay: oncoming tram
    ('s07-avroy-drone', snap(DROP + 25 * P), 20),
    ('s08-flyby', snap(DROP + 31 * P), 25),
    ('s09-junction', snap(DROP + 39 * P), 20),
    ('g3-cab-arrive', STEP, 40),  # gameplay: braking onto the Charlemagne marker, doors
    ('s10-charlemagne-boarding', snap(STEP + 10 * P), 0),
    ('s11-dusk-lamps', snap(STEP + 16 * P), 15),
    ('s02-guillemins-vault', LIFT, 30),  # landmarks passage
    ('s05-tour-paradis', snap(LIFT + 8 * P), 30),
    ('l3-opera', snap(LIFT + 16 * P), 10),
    ('s16-saint-lambert', snap(LIFT + 24 * P), None),  # ends on the arrival
    ('s12-night-sauveniere', snap(LIFT + 32 * P), 20),  # night / rain / snow / autumn, four beats each
    ('s13-rain-cab', snap(LIFT + 36 * P), 20),
    ('s14-snow', snap(LIFT + 40 * P), 0),
    ('s15-autumn', snap(LIFT + 44 * P), 0),
    ('s17-finale-drone', HIT, 0),  # under the end card
]
def frame_of(t):
    return int(round(t * FPS))

def nframes(shot):
    return len([f for f in os.listdir(os.path.join(W, 'frames', shot)) if f.endswith('.jpg')])

EDL = []
for i, (sid, t0, fin) in enumerate(CUTS):
    a = frame_of(t0)
    b = frame_of(CUTS[i + 1][1]) if i + 1 < len(CUTS) else NF
    n = b - a
    avail = nframes(sid)
    if fin is None: fin = avail - n
    assert 0 <= fin and fin + n <= avail, f'{sid}: needs frames {fin}..{fin + n - 1}, has {avail}'
    EDL.append({'shot': sid, 'start': a / FPS, 'end': b / FPS, 'f0': a, 'f1': b, 'in': fin})

def film_time(sid, src_frame):
    e = next(e for e in EDL if e['shot'] == sid)
    return e['start'] + (src_frame - e['in']) / FPS

def events(sid):
    p = os.path.join(W, 'frames', sid, 'events.json')
    return json.load(open(p))['events'] if os.path.exists(p) else []

def ev_frame(sid, typ, pred=lambda e: True):
    for x in events(sid):
        if x['e']['type'] == typ and pred(x['e']): return x['f']
    raise KeyError(f'{sid}: no {typ} event')

# ───────────────────────── on-screen text (card, in, out) ─────────────────────────
END_IN = HIT
E_ = {e['shot']: e for e in EDL}
def span(sid, a=0.5, b=0.4): return (E_[sid]['start'] + a, E_[sid]['end'] - b)
TEXT = [
    ('claim-physics', DROP + 0.9, DROP + 5.4),
    ('claim-battery', *span('s06-pantograph', 0.5, 0.35)),
    ('claim-opendata', *span('s07-avroy-drone', 0.3, 0.25)),
    ('claim-living', *span('s09-junction', 0.5, 0.35)),
    ('land-guillemins', *span('s02-guillemins-vault')),
    ('land-tour', *span('s05-tour-paradis')),
    ('land-opera', *span('l3-opera')),
    ('place-saint-lambert', *span('s16-saint-lambert')),
    ('word-night', *span('s12-night-sauveniere', 0.2, 0.2)),
    ('word-rain', *span('s13-rain-cab', 0.2, 0.2)),
    ('word-snow', *span('s14-snow', 0.2, 0.2)),
    ('word-autumn', *span('s15-autumn', 0.2, 0.15)),
    ('end', END_IN, TOTAL + 1),
]

# ───────────────────────── audio ─────────────────────────
def load(path, ch=2):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'], capture_output=True, check=True)
    return np.frombuffer(p.stdout, dtype=np.float32).reshape(-1, ch).astype(np.float64)

def db(x): return 10 ** (x / 20)

def place(mix, x, t, gain_db=0.0, fade_in=0.0, fade_out=0.0, dur=None):
    x = x.copy()
    if dur is not None: x = x[: int(dur * SR)]
    n = len(x)
    if fade_in > 0: x[: int(fade_in * SR)] *= np.linspace(0, 1, min(n, int(fade_in * SR)))[:, None]
    if fade_out > 0:
        k = min(n, int(fade_out * SR))
        x[n - k:] *= np.linspace(1, 0, k)[:, None]
    a = int(round(t * SR))
    if a < 0: x, a = x[-a:], 0
    b = min(len(mix), a + len(x))
    mix[a:b] += x[: b - a] * db(gain_db)

def bed(name, t0, t1, gain_db, fade=0.35, offset=0.0):
    """Loop a bed (manifest loop range) to cover [t0, t1]."""
    x = load(os.path.join(AUD, 'beds', name + '.mp3'))
    body = x[int(0.05 * SR): len(x) - int(0.05 * SR)]
    need = int((t1 - t0 + offset) * SR) + SR
    y = np.tile(body, (need // len(body) + 1, 1))[int(offset * SR): int(offset * SR) + int((t1 - t0) * SR)]
    return dict(x=y, t=t0, g=gain_db, fi=fade, fo=fade)

def whoosh(dur=1.0, peak=0.7, lo=300, hi=5000, seed=3):
    """Filtered-noise whoosh: band sweeps up toward the peak, then away; stereo decorrelated."""
    rng = np.random.default_rng(seed)
    n = int(dur * SR)
    t = np.arange(n) / SR
    k = np.clip(t / (peak * dur), 0, None)
    env = np.where(t < peak * dur, (t / (peak * dur)) ** 2.2, np.exp(-(t - peak * dur) / (0.18 * dur)))
    out = np.zeros((n, 2))
    for c in range(2):
        w = rng.standard_normal(n)
        fc = lo + (hi - lo) * np.where(t < peak * dur, k ** 1.5, np.exp(-(t - peak * dur) / (0.3 * dur)))
        a = np.exp(-2 * np.pi * fc / SR)
        y = np.zeros(n); s = 0.0
        for i in range(n):  # one-pole low-pass with a moving corner
            s = a[i] * s + (1 - a[i]) * w[i]; y[i] = s
        y2 = np.zeros(n); s = 0.0
        for i in range(n):
            s = a[i] * s + (1 - a[i]) * y[i]; y2[i] = s
        out[:, c] = (y - y2 * 0.6) * env
    return out / (np.abs(out).max() + 1e-9) * 0.5

def boom(dur=2.2, f0=72, f1=38):
    t = np.arange(int(dur * SR)) / SR
    f = f1 + (f0 - f1) * np.exp(-t / 0.25)
    ph = 2 * np.pi * np.cumsum(f) / SR
    y = np.sin(ph) * np.exp(-t / 0.7) * np.minimum(1, t / 0.004)
    return np.stack([y, y], 1) * 0.6

def write_wav(path, x):
    import wave
    with wave.open(path, 'wb') as wv:
        wv.setnchannels(2); wv.setsampwidth(3); wv.setframerate(SR)
        v = (np.clip(x, -1, 1) * 8388607).astype('<i4')  # 24-bit little endian: low three bytes of each int32
        wv.writeframes(np.frombuffer(v.tobytes(), np.uint8).reshape(-1, 4)[:, :3].tobytes())

def measure_lufs(x):
    """EBU R128 integrated loudness, measured by ffmpeg's ebur128 filter."""
    tmp = os.path.join(W, 'mix-measure.wav')
    write_wav(tmp, np.clip(x, -1, 1))
    p = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', tmp, '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True)
    txt = p.stderr[p.stderr.rindex('Summary:'):]
    return float(txt.split('I:')[1].split('LUFS')[0])

def true_peak_db(x):
    from scipy.signal import resample_poly
    return 20 * np.log10(max(np.abs(resample_poly(x[:, c], 4, 1)).max() for c in range(2)) + 1e-12)

def tp_limit(x, thr, look=0.002, release=0.08):
    """Look-ahead limiter on the 4x-oversampled peak (true-peak safe), smooth release."""
    from scipy.signal import resample_poly
    from scipy.ndimage import maximum_filter1d, minimum_filter1d
    up = np.max(np.stack([np.abs(resample_poly(x[:, c], 4, 1)).reshape(-1, 4).max(1)[: len(x)] for c in range(2)]), 0)
    need = np.minimum(1.0, thr * 0.98 / np.maximum(up, 1e-9))
    L = max(1, int(look * SR))
    g = minimum_filter1d(need, 2 * L + 1)
    # release: gain recovers exponentially, never above the required gain
    a = np.exp(-1 / (release * SR))
    out = np.empty_like(g); cur = 1.0
    for i in range(len(g)):
        cur = min(g[i], a * cur + (1 - a) * 1.0) if g[i] >= cur else g[i]
        out[i] = cur
    # smooth attack over the look-ahead window
    from scipy.ndimage import uniform_filter1d
    out = np.minimum(out, uniform_filter1d(out, L, mode='nearest'))
    print(f'  limiter: max gain reduction {-20 * np.log10(out.min()):.2f} dB, {100 * np.mean(out < 0.999):.2f} % of samples touched')
    return x * out[:, None]

def build_music(n):
    """The edited cue on the film timeline (see raw_of): two splices with equal-power crossfades."""
    raw = load(os.path.join(W, 'music-raw.mp3'))
    out = np.zeros((n, 2))
    def seg(f0, f1, off, fin, fout):
        a, b = int(f0 * SR), min(n, int(f1 * SR))
        r0 = int((f0 + off) * SR)
        x = raw[r0: r0 + (b - a)].copy()
        k = len(x)
        if fin > 0:
            m = int(fin * SR); x[:m] *= np.sin(np.linspace(0, np.pi / 2, m))[:, None]
        if fout > 0:
            m = int(fout * SR); x[k - m:] *= np.cos(np.linspace(0, np.pi / 2, m))[:, None]
        out[a:a + k] += x
    seg(0.0, SPLICE1 + 0.5, 2.0, 0, 1.0)
    seg(SPLICE1 - 0.5, SPLICE2 + 0.015, 6.83, 1.0, 0.03)
    seg(SPLICE2 - 0.015, TOTAL, 2.0, 0.03, 0)
    out[-int(0.4 * SR):] *= np.linspace(1, 0, int(0.4 * SR))[:, None]
    return out

# the simulator's own sound (render-audio.ts) per shot: target loudness of the used segment, LUFS (music leads)
SIM_SOUND = {
    's01-dawn-rails': -27, 'g1-cab-depart': -23, 's06-pantograph': -27, 'g2-cab-meet': -22, 's08-flyby': -23,
    's09-junction': -28, 'g3-cab-arrive': -22, 's10-charlemagne-boarding': -25, 's16-saint-lambert': -27, 's13-rain-cab': -24,
}

def build_audio():
    n = int(TOTAL * SR)
    mus = build_music(n); amb = np.zeros((n, 2)); fx = np.zeros((n, 2)); sim = np.zeros((n, 2))
    cues = []
    def cue(kind, name, t, **kw):
        cues.append({'kind': kind, 'name': name, 't': round(t, 3), **{k: v for k, v in kw.items() if isinstance(v, (int, float, str))}})
    cue('music', 'ElevenLabs cue "teaser": intro shortened by 8 beats (crossfade), 8 build beats repeated', 0.0, splice1=SPLICE1, splice2=SPLICE2)
    E = {e['shot']: e for e in EDL}

    # the simulator's own sound, frame-synced (offline render of the recorded audio inputs)
    for sid, target in SIM_SOUND.items():
        e = E.get(sid)
        if not e: continue
        x = load(os.path.join(W, 'frames', sid, 'sim-audio.wav'))
        a = int(e['in'] / FPS * SR)
        xs = x[a: a + int((e['end'] - e['start'] + 0.12) * SR)]
        L = measure_lufs(np.vstack([xs, xs, xs]))  # (tiled: gating needs a few seconds)
        place(sim, xs, e['start'], target - L, 0.04, 0.12)
        cue('sim', f'simulator sound: {sid}', e['start'], end=round(e['end'], 3), lufs_in=round(L, 1), target=target)

    # ambience beds where there is no simulator sound
    beds = [
        ('park', 's01-dawn-rails', 's01-dawn-rails', -10),
        ('platform', 's03-guillemins-doors', 's03-guillemins-doors', -3),
        ('street-day', 's02-guillemins-vault', 's02-guillemins-vault', -9),
        ('street-day', 's07-avroy-drone', 's07-avroy-drone', -14),
        ('night-city', 's11-dusk-lamps', 's11-dusk-lamps', -9),
        ('street-day', 's05-tour-paradis', 's05-tour-paradis', -11),
        ('street-day', 'l3-opera', 'l3-opera', -11),
        ('night-city', 's12-night-sauveniere', 's12-night-sauveniere', -9),
        ('platform', 's14-snow', 's14-snow', -12),
        ('park', 's15-autumn', 's15-autumn', -13),
        ('park', 's17-finale-drone', 's17-finale-drone', -16),
    ]
    for i, (name, a, b, g) in enumerate(beds):
        t0, t1 = E[a]['start'], E[b]['end']
        bd = bed(name, max(0, t0 - 0.15), t1 + 0.15, g, offset=3.1 * i)
        place(amb, bd['x'], bd['t'], bd['g'], 0.3, 0.3)
        cue('bed', name, t0, end=round(t1, 3), gain=g)

    sfx = lambda f: load(os.path.join(AUD, 'sfx', f + '.mp3'))
    ann = lambda f: load(os.path.join(AUD, 'announcements', f + '.mp3'))
    # S03 (no recorded sound): door mechanism at the cut-in, closed chime, departure gong on the simulation's bell event
    s3 = 's03-guillemins-doors'
    t_motion = film_time(s3, ev_frame(s3, 'doorMotion', lambda e: e.get('opening') is False))
    t_bell = film_time(s3, ev_frame(s3, 'bell', lambda e: e.get('on') is True))
    t_warn = max(E[s3]['start'], film_time(s3, ev_frame(s3, 'doorChime', lambda e: e.get('kind') == 'closeWarning')))
    beeps = sfx('door-warning')[int(0.05 * SR): int(2.13 * SR)]
    reps = np.tile(beeps, (int((t_motion - t_warn) / 2.08) + 2, 1))[: int((t_motion - t_warn + 0.15) * SR)]
    place(fx, reps, t_warn, -9, 0.02, 0.08); cue('sfx', 'door-warning', t_warn, end=round(t_motion, 3))
    place(fx, sfx('door-close'), max(E[s3]['start'], t_motion - 0.05), -6); cue('sfx', 'door-close', t_motion)
    place(fx, sfx('chime-closed'), t_bell - 0.9, -12); cue('sfx', 'chime-closed', t_bell - 0.9)
    place(fx, sfx('gong-a'), t_bell, -1); cue('sfx', 'gong-a (departure gong, sim bell event)', t_bell)
    # S08: a light synthetic whoosh on top of the simulator's pass-by
    t_pass = E['s08-flyby']['start'] + (100 - E['s08-flyby']['in']) / FPS
    place(fx, whoosh(1.6, 0.55, 200, 3500, 5), t_pass - 0.88, -15); cue('sfx', 'whoosh (synth, fly-by)', t_pass)
    # announcement before Charlemagne (over the junction, before the braking shot)
    t_ann = E['g3-cab-arrive']['start'] - 2.4
    place(fx, sfx('pa-chime'), t_ann - 1.15, -10); cue('sfx', 'pa-chime', t_ann - 1.15)
    place(fx, ann('next-charlemagne'), t_ann, -1); cue('voice', 'Prochain arrêt : Charlemagne', t_ann)
    # terminus announcement at Place Saint-Lambert
    t_term = E['s16-saint-lambert']['start'] + 0.9
    place(fx, sfx('pa-chime'), t_term - 1.15, -10); cue('sfx', 'pa-chime', t_term - 1.15)
    place(fx, ann('terminus-place-saint-lambert'), t_term, -1); cue('voice', 'Terminus : Place Saint-Lambert. Tous les voyageurs descendent.', t_term)
    # end card: rising whoosh into the final hit + sub boom
    place(fx, whoosh(1.4, 0.92, 150, 6000, 9), HIT - 1.29, -10); cue('sfx', 'whoosh (synth, into the end card)', HIT)
    place(fx, boom(), HIT, -9); cue('sfx', 'boom (synth, end card)', HIT)
    amb += sim

    # ducking: music under the announcements (smooth gain curve)
    g = np.ones(n)
    for t0, t1, d in [(t_ann - 1.3, t_ann + 1.9, -6), (t_term - 1.3, t_term + 3.7, -6)]:
        a, b = int(t0 * SR), int(t1 * SR); r = int(0.35 * SR)
        g[a:b] = np.minimum(g[a:b], db(d))
        g[a - r:a] = np.minimum(g[a - r:a], np.linspace(1, db(d), r))
        g[b:b + r] = np.minimum(g[b:b + r], np.linspace(db(d), 1, r))
    mix = mus * g[:, None] + amb + fx
    # ambience fades with the opening fade-in from black
    mix[: int(1.0 * SR)] *= np.linspace(0, 1, int(1.0 * SR))[:, None] ** 0.5
    # loudness: linear gain to -16 LUFS integrated (EBU R128), then a true-peak look-ahead limiter at -2.0 dBTP (AAC overshoot margin)
    for it in range(3):
        I = measure_lufs(mix)
        mix *= db(-16.0 - I)
        mix = tp_limit(mix, db(-2.0))
    I, TP = measure_lufs(mix), true_peak_db(mix)
    print(f'audio: integrated {I:.2f} LUFS, true peak {TP:.2f} dBTP')
    write_wav(os.path.join(W, 'mix.wav'), mix)
    return cues

# ───────────────────────── picture ─────────────────────────
_cards = {}
def card(cid):
    if cid not in _cards: _cards[cid] = Image.open(os.path.join(W, 'cards', cid + '.png')).convert('RGBA')
    return _cards[cid]

def ease(x): x = min(1, max(0, x)); return x * x * (3 - 2 * x)

def text_layer(t):
    """[(rgba image, alpha, dy, scale)] for the text visible at film time t."""
    out = []
    for cid, a, b in TEXT:
        if not (a <= t < b): continue
        fi = 0.6 if cid == 'end' else 0.35
        fo = 0.3
        al = ease((t - a) / fi) * (1 - ease((t - (b - fo)) / fo) if cid != 'end' else 1)
        k = ease((t - a) / fi)
        if cid.startswith('word'): out.append((card(cid), al, 0, 1.06 - 0.06 * k))
        elif cid == 'end': out.append((card(cid), al, 0, 1.025 - 0.025 * ease((t - a) / 1.6)))
        else: out.append((card(cid), al, int(round(14 * (1 - k))), 1.0))
    return out

def composite(base, layers):
    img = base.convert('RGBA')
    for im, al, dy, sc in layers:
        if al <= 0.002: continue
        L = im
        if abs(sc - 1) > 1e-3:
            w, h = int(1920 * sc), int(1080 * sc)
            L = im.resize((w, h), Image.BICUBIC).crop(((w - 1920) // 2, (h - 1080) // 2, (w - 1920) // 2 + 1920, (h - 1080) // 2 + 1080))
        if dy: L = L.transform(L.size, Image.AFFINE, (1, 0, 0, 0, 1, -dy))
        if al < 0.999:
            r, g, b, a = L.split(); L = Image.merge('RGBA', (r, g, b, a.point(lambda v: int(v * al))))
        img = Image.alpha_composite(img, L)
    return img.convert('RGB')

def frame_image(fi):
    t = fi / FPS
    e = next(e for e in EDL if e['f0'] <= fi < e['f1'])
    src = e['in'] + fi - e['f0']
    im = Image.open(os.path.join(W, 'frames', e['shot'], f'f{src:05d}.jpg')).convert('RGB')
    if t >= HIT - 0.5:  # end card: the finale drone keeps flying, darkened and softened under the wordmark
        k = ease((t - (HIT - 0.5)) / 1.1)
        if k > 0:
            soft = im.filter(ImageFilter.GaussianBlur(5 * k))
            im = ImageEnhance.Brightness(soft).enhance(1 - 0.58 * k)
    im = composite(im, text_layer(t))
    fade = 1.0
    if t < 1.0: fade = ease(t / 1.0)
    if t > TOTAL - 0.6: fade = min(fade, 1 - ease((t - (TOTAL - 0.6)) / 0.6))
    if fade < 0.999: im = ImageEnhance.Brightness(im).enhance(fade)
    return im

def build_video():
    cmd = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
           '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1920x1080', '-r', str(FPS), '-i', '-',
           '-i', os.path.join(W, 'mix.wav'),
           '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
           '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-maxrate', '14M', '-bufsize', '20M', '-profile:v', 'high', '-level', '4.1',
           '-g', '60', '-bf', '2', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
           '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-movflags', '+faststart', '-shortest', OUT]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for fi in range(NF):
        p.stdin.write(frame_image(fi).tobytes())
        if fi % 300 == 0: print(f'  video frame {fi}/{NF}', flush=True)
    p.stdin.close()
    assert p.wait() == 0

def build_web():
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', OUT, '-vf', 'scale=1280:720:flags=lanczos',
                    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-maxrate', '6M', '-bufsize', '9M', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
                    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
                    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', os.path.join(HERE, 'liege-tram-simulator-teaser-720p.mp4')], check=True)

def build_poster():
    base = Image.open(os.path.join(W, 'frames', 's02-guillemins-vault', 'f00120.jpg')).convert('RGB')
    composite(base, [(card('poster'), 1.0, 0, 1.0)]).save(os.path.join(HERE, 'poster.jpg'), quality=92)

if __name__ == '__main__':
    steps = sys.argv[1:] or ['audio', 'video', 'web', 'poster']
    edl = {'fps': FPS, 'total': TOTAL, 'music_offset': M0, 'film_onsets': [round(o, 4) for o in ONSETS], 'splices': [SPLICE1, SPLICE2], 'drop': DROP, 'lift': LIFT, 'hit': HIT, 'shots': EDL,
           'text': [{'card': c, 'in': round(a, 3), 'out': round(min(b, TOTAL), 3)} for c, a, b in TEXT]}
    for e in EDL: print(f"{e['start']:6.2f}–{e['end']:6.2f}  {e['shot']:26s} frames {e['in']}–{e['in'] + e['f1'] - e['f0'] - 1}")
    if 'audio' in steps: edl['sound'] = build_audio()
    elif os.path.exists(os.path.join(W, 'edl.json')): edl['sound'] = json.load(open(os.path.join(W, 'edl.json'))).get('sound', [])
    json.dump(edl, open(os.path.join(W, 'edl.json'), 'w'), indent=1)
    if 'video' in steps: build_video()
    if 'web' in steps: build_web()
    if 'poster' in steps: build_poster()
