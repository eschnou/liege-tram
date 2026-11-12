#!/usr/bin/env python3
"""Post-processing: raw ElevenLabs masters (.cache/raw) -> public/assets/audio/** + manifest.json.
Trim silence, loudness-normalise, build seamless loops, encode mp3 with ffmpeg. Idempotent and offline (no API calls).
Usage: process.py [--only id,id]   (reads tools/audio-gen/.cache/jobs.json, written by generate.ts)"""
import json, os, subprocess, sys, tempfile, datetime
import numpy as np
from scipy.io import wavfile
from scipy.signal import lfilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
CACHE = os.path.join(HERE, '.cache')
OUT = os.path.join(ROOT, 'public', 'assets', 'audio')
SR = 44100
MARGIN = 0.05  # seconds of periodic extension on each side of a bed loop, absorbs codec padding

def decode(path, ch=1):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'], capture_output=True, check=True)
    x = np.frombuffer(p.stdout, dtype=np.float32).astype(np.float64)
    return x.reshape(-1, ch) if ch > 1 else x

def encode(x, path, bitrate):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    ch = 1 if x.ndim == 1 else x.shape[1]
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as t:
        wavfile.write(t.name, SR, x.astype(np.float32))
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', t.name, '-c:a', 'libmp3lame', '-b:a', bitrate, '-ac', str(ch), '-ar', str(SR), '-map_metadata', '-1', '-write_xing', '1', path], check=True)
    os.unlink(t.name)

# ───────── loudness (ITU-R BS.1770 / EBU R128 integrated, gated) ─────────
def _bq(b, a): return np.array(b) / a[0], np.array(a) / a[0]
def k_weight(x):
    G, Q, fc = 3.99984385397, 0.7071752369554193, 1681.9744509555319
    A = 10 ** (G / 40); w0 = 2 * np.pi * fc / SR; al = np.sin(w0) / (2 * Q); c = np.cos(w0); sA = 2 * np.sqrt(A) * al
    b = [A * ((A + 1) + (A - 1) * c + sA), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - sA)]
    a = [(A + 1) - (A - 1) * c + sA, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - sA]
    y = lfilter(*_bq(b, a), x)
    Q2, fc2 = 0.5003270373253953, 38.13547087613982
    w0 = 2 * np.pi * fc2 / SR; al = np.sin(w0) / (2 * Q2); c = np.cos(w0)
    b = [(1 + c) / 2, -(1 + c), (1 + c) / 2]; a = [1 + al, -2 * c, 1 - al]
    return lfilter(*_bq(b, a), y)

def lufs(x):
    x = x if x.ndim == 2 else x[:, None]
    y = np.stack([k_weight(x[:, i]) for i in range(x.shape[1])], 1)
    blk, hop = int(0.4 * SR), int(0.1 * SR)
    if len(y) < blk: return -0.691 + 10 * np.log10(max(np.sum(np.mean(y * y, 0)), 1e-12))
    z = np.array([np.sum(np.mean(y[i:i + blk] ** 2, 0)) for i in range(0, len(y) - blk + 1, hop)])
    l = -0.691 + 10 * np.log10(np.maximum(z, 1e-12))
    z1 = z[l > -70]
    if len(z1) == 0: return -70.0
    gate = -0.691 + 10 * np.log10(np.mean(z1)) - 10
    z2 = z[l > gate]
    return float(-0.691 + 10 * np.log10(np.mean(z2))) if len(z2) else -70.0

def db(v): return 20 * np.log10(max(v, 1e-9))
def env(x, win=0.01):
    m = np.abs(x) if x.ndim == 1 else np.abs(x).max(1)
    n = int(win * SR)
    k = len(m) // n
    return np.sqrt(np.mean(m[:k * n].reshape(k, n) ** 2, 1)) if k else m

def fade(x, a=0.0, b=0.0):
    x = x.copy()
    na, nb = int(a * SR), int(b * SR)
    if na: x[:na] *= (np.linspace(0, 1, na) if x.ndim == 1 else np.linspace(0, 1, na)[:, None])
    if nb: x[-nb:] *= (np.linspace(1, 0, nb) if x.ndim == 1 else np.linspace(1, 0, nb)[:, None])
    return x

def xfade_loop(s, X, power=True):
    """Periodic signal of period P=len(s)-X whose wrap is continuous: y[t<X] mixes head s[t] (in) with s[P+t] (out)."""
    n = int(X * SR)
    P = len(s) - n
    t = np.linspace(0, 1, n, endpoint=False)
    wi, wo = (np.sin(t * np.pi / 2), np.cos(t * np.pi / 2)) if power else (t, 1 - t)
    if s.ndim == 2: wi, wo = wi[:, None], wo[:, None]
    y = s[:P].copy()
    y[:n] = wi * s[:n] + wo * s[P:P + n]
    return y

def tile(y, start, length):
    idx = (np.arange(length) + start) % len(y)
    return y[idx]

def finish(x, post):
    """Loudness / peak normalisation of the final signal (returns scaled copy)."""
    g = 1.0
    if post.get('lufs') is not None:
        g = 10 ** ((post['lufs'] - lufs(x)) / 20)
    pk = np.max(np.abs(x * g))
    lim = 10 ** (post.get('peakDb', -1.5) / 20)
    if post.get('lufs') is None: g = lim / max(np.max(np.abs(x)), 1e-9)
    elif pk > lim: g *= lim / pk
    return x * g

def speech_level(x, post):
    """Hit the LUFS target with a soft peak limiter so every announcement has the same loudness (no clipping)."""
    c = 10 ** (post.get('peakDb', -1.5) / 20); t = 0.3
    def soft(v):
        a = np.abs(v)
        return np.where(a <= t, v, np.sign(v) * (t + (c - t) * np.tanh((a - t) / (c - t))))
    g = 10 ** ((post['lufs'] - lufs(x)) / 20)
    for _ in range(4):
        y = soft(x * g)
        g *= 10 ** ((post['lufs'] - lufs(y)) / 20)
    return soft(x * g)

def process(job):
    post = job['post']
    raw = os.path.join(CACHE, job['raw'])
    mode = post['mode']
    info = {}
    if mode == 'music':
        x = decode(raw, 2)
        y = xfade_loop(x, post.get('xfade', 4), True)
        y = fade(finish(y, post), 0.008, 0.008)
        info.update(loop=True, loopStart=0.0, loopEnd=len(y) / SR)
        return y, info
    x = decode(raw, 1)
    if post.get('hp'):
        from scipy.signal import butter, sosfilt
        x = sosfilt(butter(2, post['hp'], 'highpass', fs=SR, output='sos'), x)
    e = env(x); hop = 0.01
    if mode == 'speech':
        thr = 10 ** (-46 / 20)
        idx = np.where(e > thr)[0]
        a, b = (idx[0], idx[-1]) if len(idx) else (0, len(e) - 1)
        s0 = max(0, int((a * hop - 0.04) * SR)); s1 = min(len(x), int(((b + 1) * hop + 0.15) * SR))
        y = fade(speech_level(x[s0:s1], post), 0.008, 0.1)
        return y, info
    if mode == 'oneshot':
        pk = e.max()
        idx = np.where(e > pk * 10 ** (-50 / 20))[0]
        s0 = max(0, int(idx[0] * hop * SR) - int(0.005 * SR)); s1 = min(len(x), int((idx[-1] + 1) * hop * SR) + int(0.03 * SR))
        y = fade(x[s0:s1], 0.002, 0.04)
        return finish(y, post), info
    if mode == 'sustain':
        pk = e.max()
        last = np.where(e > pk * 10 ** (-40 / 20))[0][-1] * hop
        a = post.get('body', [0.45])[0]
        b = post.get('body', [0, last - 0.3])[1] if 'body' in post else last - 0.3
        X = post.get('xfade', 0.12); n = int(X * SR)
        ai = int(a * SR)
        head = x[ai:ai + n]
        best, bi = -2, int(b * SR)
        for ee in range(int((b - 0.05) * SR), int(b * SR), 8):   # align the tail with the head (phase) before blending
            seg = x[ee - n:ee]
            c = float(np.dot(head, seg) / (np.linalg.norm(head) * np.linalg.norm(seg) + 1e-9))
            if c > best: best, bi = c, ee
        s = x[ai:bi]
        y = xfade_loop(s, X, power=False)
        P = len(y)
        body = tile(y, n, P + int(MARGIN * SR))
        pre = x[:ai + n]
        out = np.concatenate([pre, body])
        out = finish(fade(out, 0.004, 0), post)
        info.update(loop=True, loopStart=(ai + n) / SR, loopEnd=(ai + n + P) / SR, sustain=True, release=0.06)
        return out, info
    if mode == 'loop':
        X = post.get('xfade', 2.0)
        if post.get('rhythm'):
            thr = e.max() * 0.35
            on = [i for i in range(1, len(e)) if e[i] > thr >= e[i - 1]]
            if len(on) >= 3:
                T = float(np.median(np.diff(on))) * hop
                k = len(on) - 1
                st = max(0, int((on[0] * hop - 0.006) * SR))
                s = x[st:st + int(k * T * SR) + int(X * SR)]
                if len(s) < int(k * T * SR) + int(X * SR): s = np.concatenate([s, np.zeros(int(k * T * SR) + int(X * SR) - len(s))])
                y = xfade_loop(s, X, power=False)
                info['beatSeconds'] = round(T, 4)
            else:
                y = xfade_loop(x, X)
        else:
            y = xfade_loop(x, X)
        y = finish(y, post)
        m = int(MARGIN * SR)
        out = tile(y, len(y) - m, len(y) + 2 * m)
        info.update(loop=True, loopStart=MARGIN, loopEnd=MARGIN + len(y) / SR)
        return out, info
    raise ValueError(mode)

def main():
    only = None
    for a in sys.argv[1:]:
        if a.startswith('--only='): only = a[7:].split(',')
    jobs = json.load(open(os.path.join(CACHE, 'jobs.json')))
    mpath = os.path.join(OUT, 'manifest.json')
    old = json.load(open(mpath)) if os.path.exists(mpath) else {'files': []}
    byid = {f['id']: f for f in old['files']}
    for j in jobs:
        if only and j['id'] not in only: continue
        raw = os.path.join(CACHE, j['raw'])
        if not os.path.exists(raw): continue
        dst = os.path.join(OUT, j['out'])
        y, info = process(j)
        encode(y, dst, j['post']['bitrate'])
        # measure what was actually written (decoded mp3)
        z = decode(dst, 2 if j['post'].get('stereo') else 1)
        e = {
            'id': j['id'], 'kind': j['kind'] if j['kind'] != 'sfx' or True else j['kind'], 'file': j['out'],
            'text': j.get('text'), 'prompt': j.get('prompt'), 'lang': j.get('lang'),
            'duration': round(len(z) / SR, 3), 'loudnessLufs': round(float(lufs(z)), 1), 'peakDb': round(float(db(np.max(np.abs(z)))), 2),
            'bytes': os.path.getsize(dst), 'channels': 2 if j['post'].get('stereo') else 1,
            'loop': bool(info.get('loop', False)),
            'voice': j.get('voice'), 'model': j['model'], 'requestHash': j['hash'], 'note': j.get('note'),
        }
        for k in ('loopStart', 'loopEnd', 'sustain', 'release', 'beatSeconds'):
            if k in info: e[k] = round(info[k], 4) if isinstance(info[k], float) else info[k]
        byid[j['id']] = {k: v for k, v in e.items() if v is not None}
        print(f"{j['id']:32s} {e['duration']:7.2f}s {e['loudnessLufs']:6.1f} LUFS pk {e['peakDb']:6.2f} {e['bytes']//1024:5d} KB", flush=True)
    files = sorted(byid.values(), key=lambda f: (['announcement', 'sfx', 'bed', 'music'].index(f['kind']), f['id']))
    man = {
        'version': 1,
        'generated': datetime.date.today().isoformat(),
        'generator': 'tools/audio-gen (offline; ElevenLabs text-to-speech, sound-generation and music APIs)',
        'licence': 'Audio generated with ElevenLabs on the project owner\'s paid (Creator) plan; commercial use under the ElevenLabs terms of service and (for music) music terms. Voice: library voice used under the same account terms. No third-party samples.',
        'voice': {'name': 'Audrey', 'model': 'eleven_multilingual_v2', 'alternatives': ['Lucie - Support Agent', 'Anna - Audiobook Narrator']},
        'loopNote': 'Beds and sustained effects loop between loopStart and loopEnd (seconds, inside the file): the margin outside the range absorbs mp3 encoder padding. music/landing.mp3 is a plain seamless loop (wrap = file end).',
        'totalBytes': sum(f['bytes'] for f in files),
        'files': files,
    }
    json.dump(man, open(mpath, 'w'), ensure_ascii=False, indent=1)
    print('manifest:', len(files), 'files,', man['totalBytes'] // 1024, 'KB')

if __name__ == '__main__':
    main()
