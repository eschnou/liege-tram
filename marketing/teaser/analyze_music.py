#!/usr/bin/env python3
"""Structure of the teaser cue (no listening): loudness envelope, spectral-flux onsets, tempo and beat grid, big hits.
Usage: python3 -I marketing/teaser/analyze_music.py [work/music-raw.mp3] -> work/music-analysis.json + work/music-analysis.png
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'work', 'music-raw.mp3')
SR = 22050
x = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', SRC, '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'], capture_output=True, check=True).stdout, dtype=np.float32).astype(np.float64)
dur = len(x) / SR
hop, win = 512, 2048
n = 1 + (len(x) - win) // hop
frames = np.lib.stride_tricks.as_strided(x, shape=(n, win), strides=(x.strides[0] * hop, x.strides[0]))
spec = np.abs(np.fft.rfft(frames * np.hanning(win), axis=1))
t = (np.arange(n) * hop + win / 2) / SR
rms_db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)
# loudness envelope smoothed over ~0.5 s
k = int(0.5 * SR / hop)
env = np.convolve(rms_db, np.ones(k) / k, mode='same')
# spectral flux (log-compressed), half-wave rectified
ls = np.log1p(10 * spec)
flux = np.maximum(0, np.diff(ls, axis=0)).sum(axis=1)
flux = np.concatenate([[0], flux])
flux = (flux - np.median(flux)) / (np.percentile(flux, 95) - np.median(flux) + 1e-9)
# low-band flux (kicks / hits)
lo = ls[:, : int(150 / (SR / win))]
lflux = np.concatenate([[0], np.maximum(0, np.diff(lo, axis=0)).sum(axis=1)])
lflux = lflux / (np.percentile(lflux, 99) + 1e-9)
# onsets: local maxima above an adaptive threshold
def peaks(sig, thr, gap):
    out = []
    for i in range(1, len(sig) - 1):
        if sig[i] > thr[i] and sig[i] >= sig[i - 1] and sig[i] >= sig[i + 1]:
            if out and (i - out[-1]) * hop / SR < gap:
                if sig[i] > sig[out[-1]]: out[-1] = i
                continue
            out.append(i)
    return out
thr = np.convolve(flux, np.ones(43) / 43, mode='same') + 0.6
on = peaks(flux, thr, 0.12)
# tempo from the autocorrelation of the flux between 0:12 and 1:20 (60..180 BPM)
a, b = int(12 * SR / hop), int(80 * SR / hop)
f = flux[a:b] - flux[a:b].mean()
ac = np.correlate(f, f, mode='full')[len(f) - 1:]
lags = np.arange(len(ac)) * hop / SR
sel = (lags > 60 / 180) & (lags < 60 / 60)
period = lags[sel][np.argmax(ac[sel])]
bpm = 60 / period
# beat phase: maximise the summed flux on the grid
best, phase = -1, 0
for ph in np.linspace(0, period, 60, endpoint=False):
    g = np.arange(12 + ph, 84, period)
    s = sum(flux[min(n - 1, int(gg * SR / hop))] for gg in g)
    if s > best: best, phase = s, ph
beats = [round(12 + phase + i * period, 3) for i in range(int((dur - 12) / period) + 1) if 12 + phase + i * period < dur]
# strongest hits (low-band flux x loudness)
score = lflux * (10 ** (env / 20))
hits = sorted(peaks(score, np.full(n, np.percentile(score, 98)), 1.5), key=lambda i: -score[i])[:12]
sec = lambda i: round(float(t[i]), 3)
res = {
    'file': os.path.relpath(SRC, HERE), 'duration': round(dur, 3), 'bpm': round(bpm, 2), 'period': round(period, 4), 'beats': beats,
    'envelope_db_per_s': [round(float(env[min(n - 1, int(s * SR / hop))]), 1) for s in range(int(dur) + 1)],
    'onsets': [sec(i) for i in on], 'hits': sorted(sec(i) for i in hits),
    'last_sound': round(float(t[np.where(rms_db > rms_db.max() - 50)[0][-1]]), 2),
}
os.makedirs(os.path.join(HERE, 'work'), exist_ok=True)
json.dump(res, open(os.path.join(HERE, 'work', 'music-analysis.json'), 'w'), indent=1)
# picture: envelope + flux + onsets + hits, 10 px per second
W, H = int(dur * 20) + 40, 360
im = Image.new('RGB', (W, H), (14, 16, 20)); d = ImageDraw.Draw(im)
X = lambda s: 20 + s * 20
for s in range(0, int(dur) + 1):
    d.line([(X(s), 0), (X(s), H)], fill=(40, 44, 52) if s % 5 else (80, 86, 98))
    if s % 5 == 0: d.text((X(s) + 2, H - 12), f'{s}', fill=(170, 170, 170))
pts = [(X(t[i]), 160 - (env[i] + 60) * 2.4) for i in range(0, n, 4)]
d.line(pts, fill=(242, 184, 75), width=2)
pts = [(X(t[i]), 330 - min(1.6, flux[i]) * 90) for i in range(0, n, 2)]
d.line(pts, fill=(90, 150, 230), width=1)
for i in on: d.line([(X(t[i]), 180), (X(t[i]), 190)], fill=(255, 255, 255))
for h in res['hits']: d.line([(X(h), 0), (X(h), H)], fill=(226, 35, 47), width=2)
for bt in beats[::4]: d.line([(X(bt), 195), (X(bt), 205)], fill=(120, 220, 140), width=2)
im.save(os.path.join(HERE, 'work', 'music-analysis.png'))
print(json.dumps({k: v for k, v in res.items() if k not in ('beats', 'onsets')}, indent=None))
print('beats[0:8]', beats[:8], '... n', len(beats))
