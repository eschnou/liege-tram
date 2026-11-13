#!/usr/bin/env python3
"""Objective checks of the final teaser (no watching / listening).

    python3 -I marketing/teaser/check.py [file.mp4]

- ffprobe: duration, streams, bitrate
- contact sheet: one frame every 2 s → work/contact-sheet.jpg
- per-frame luma statistics (decoded at 384×216): black / white frames, frozen frames (no change), flashes
  (a luma jump that is not at a cut and reverses within a few frames), exposure per shot
- loudness: EBU R128 integrated, LRA, true peak (ffmpeg ebur128)
- sync: cut times vs music onsets, departure gong vs the simulation's bell event (from work/edl.json)
Writes work/check.json.
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
W = os.path.join(HERE, 'work')
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'liege-tram-simulator-teaser.mp4')
EDL = json.load(open(os.path.join(W, 'edl.json')))
res = {}

pr = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', SRC], capture_output=True, text=True).stdout)
v = next(s for s in pr['streams'] if s['codec_type'] == 'video')
a = next(s for s in pr['streams'] if s['codec_type'] == 'audio')
res['probe'] = {'duration': float(pr['format']['duration']), 'bitrate_mbps': round(int(pr['format']['bit_rate']) / 1e6, 2), 'size_mb': round(int(pr['format']['size']) / 1e6, 1),
                'video': f"{v['codec_name']} {v['profile']} {v['width']}x{v['height']} {v['r_frame_rate']} {v['pix_fmt']} {v.get('color_space', '?')} frames {v.get('nb_frames')} {round(int(v['bit_rate']) / 1e6, 2)} Mbps",
                'audio': f"{a['codec_name']} {a['sample_rate']} Hz {a['channels']} ch {round(int(a['bit_rate']) / 1e3)} kbps"}
print(json.dumps(res['probe'], indent=1))

# decode once, small, RGB
w, h = 384, 216
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', SRC, '-vf', f'scale={w}:{h}:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
fr = np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)
n = len(fr)
luma = (fr[..., 0] * 0.2126 + fr[..., 1] * 0.7152 + fr[..., 2] * 0.0722)
mean = luma.mean(axis=(1, 2))
diff = np.abs(np.diff(luma, axis=0)).mean(axis=(1, 2))  # mean abs change to the next frame
cuts = [round(s['start'] * 30) for s in EDL['shots']][1:]
near_cut = lambda i: any(abs(i + 1 - c) <= 1 for c in cuts)
black = [i for i in range(n) if mean[i] < 4 and not (i < 30 or i > n - 20)]
white = [i for i in range(n) if mean[i] > 235]
frozen = [i for i in range(n - 1) if diff[i] < 0.05 and 30 < i < n - 20]
# flash: a frame whose mean jumps > 6 levels vs both neighbours in the same direction (spike), away from cuts
flash = [i for i in range(1, n - 1) if not near_cut(i) and not near_cut(i - 1) and abs(mean[i] - mean[i - 1]) > 6 and abs(mean[i] - mean[i + 1]) > 6 and np.sign(mean[i] - mean[i - 1]) == np.sign(mean[i] - mean[i + 1])]
# within-shot step changes (> 8 levels frame-to-frame)
jumps = [(i, round(float(mean[i + 1] - mean[i]), 1)) for i in range(n - 1) if not near_cut(i) and abs(mean[i + 1] - mean[i]) > 8]
shots = []
for s in EDL['shots']:
    a0, b0 = round(s['start'] * 30), min(n, round(s['end'] * 30))
    m = mean[a0:b0]
    shots.append({'shot': s['shot'], 'start': round(s['start'], 2), 'mean_luma': round(float(m.mean()), 1), 'min': round(float(m.min()), 1), 'max': round(float(m.max()), 1),
                  'motion': round(float(diff[a0:b0 - 1].mean()), 2), 'max_step': round(float(np.abs(np.diff(m)).max()), 2)})
res['frames'] = {'count': n, 'black': black, 'white': white, 'frozen': frozen, 'flash': flash, 'jumps': jumps, 'shots': shots}
print(f'frames {n}: black {black[:10]} white {white[:10]} frozen {frozen[:20]} flash {flash} jumps {jumps[:10]}')
for s in shots: print(f"  {s['start']:6.2f} {s['shot']:26s} luma {s['mean_luma']:6.1f} [{s['min']:5.1f}–{s['max']:5.1f}] motion {s['motion']:5.2f} max step {s['max_step']}")

# contact sheet, one frame every 2 s, at full decode resolution of this pass
cols, tw, th = 5, w, h
idx = list(range(0, n, 60))
sheet = Image.new('RGB', (cols * tw, ((len(idx) + cols - 1) // cols) * (th + 16)), (14, 16, 20))
d = ImageDraw.Draw(sheet)
for k, i in enumerate(idx):
    x, y = (k % cols) * tw, (k // cols) * (th + 16)
    sheet.paste(Image.fromarray(fr[i]), (x, y + 16))
    d.text((x + 4, y + 2), f'{i / 30:5.1f}s', fill=(230, 230, 230))
sheet.save(os.path.join(W, 'contact-sheet.jpg'), quality=88)

# loudness
p = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', SRC, '-map', '0:a', '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True)
summ = p.stderr[p.stderr.rindex('Summary:'):]
grab = lambda key, unit: float(summ.split(key)[1].split(unit)[0])
res['loudness'] = {'I_LUFS': grab('I:', 'LUFS'), 'LRA_LU': grab('LRA:', 'LU'), 'true_peak_dBFS': grab('Peak:', 'dBFS')}
print('loudness', res['loudness'])

# sync
MA = json.load(open(os.path.join(W, 'music-analysis.json')))
on = np.array(EDL['film_onsets']) if 'film_onsets' in EDL else np.array(MA['onsets']) - EDL['music_offset']
sync = []
for s in EDL['shots'][1:]:
    t = s['start']; o = on[np.argmin(np.abs(on - t))]
    sync.append({'cut': s['shot'], 't': round(t, 3), 'nearest_onset': round(float(o), 3), 'offset_ms': round((t - o) * 1000)})
gong = next((c for c in EDL.get('sound', []) if c['name'].startswith('gong-a')), None)
res['sync'] = {'cuts': sync, 'drop_cut': EDL['drop'], 'hit_card': EDL['hit'], 'gong': gong}
for x in sync: print(f"  cut {x['t']:6.2f} {x['cut']:26s} nearest onset {x['nearest_onset']:6.2f} ({x['offset_ms']:+d} ms)")
json.dump(res, open(os.path.join(W, 'check.json'), 'w'), indent=1)
