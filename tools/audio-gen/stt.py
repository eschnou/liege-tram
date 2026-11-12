#!/usr/bin/env python3
"""Local French speech-to-text (faster-whisper) for validating generated announcements.
(The account's API key has no speech_to_text permission, so validation is done locally.)
Usage: stt.py out.json file [file...]   -> {file: transcript}. No prompt biasing: names must be recognised unaided."""
import json, sys
from faster_whisper import WhisperModel
out, files = sys.argv[1], sys.argv[2:]
m = WhisperModel('small', device='cpu', compute_type='int8', cpu_threads=4)
res = {}
for f in files:
    segs, info = m.transcribe(f, language='fr', beam_size=5, temperature=0, condition_on_previous_text=False)
    res[f] = ' '.join(s.text.strip() for s in segs).strip()
    print(f.split('/')[-1], '=>', res[f], flush=True)
json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)
