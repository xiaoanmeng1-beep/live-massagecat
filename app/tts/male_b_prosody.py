"""Paired delivery adapter, specifically for the unmodified male B voice.

Only numerical predictors are used at inference. No teacher speech, embedding,
per-line lookups, network, random pitch shifts, added breaths or phrase splices.
"""
from functools import lru_cache
from pathlib import Path
import re

import numpy as np
from scipy.ndimage import binary_closing, gaussian_filter1d as smooth

from male_prosody import LETTERS, STEP, _features, _profile, resynthesise

MODEL = 'male-b-delivery-v2.npz'
N_FEATURES = 90
N_BREAK = 13


@lru_cache(maxsize=1)
def calibration():
    with np.load(Path(__file__).with_name(MODEL), allow_pickle=False) as source:
        model = dict(source)
    shapes = {'curve': (N_FEATURES + 1, 3), 'breath': (N_BREAK + 1,), 'style': (6,)}
    if (model.keys() != shapes.keys() or
            any(x.shape != shapes[k] or not np.isfinite(x).all() for k, x in model.items())):
        raise ValueError('男声 B 节奏数据版本不匹配')
    return model


def _text_edges(text):
    count = len(LETTERS.findall(text))
    punctuation = [(len(LETTERS.findall(text[:m.start()])), m.group())
                   for m in re.finditer(r'[。！？，、；!?;,]', text)]
    return max(1, count), [(p, c) for p, c in punctuation if 0 < p < count]


def _breaths(t, activity, voiced, energy, text):
    """Locate potential breath groups acoustically, never split on a comma.

    Distances to punctuation are soft confidence features. A pause is eligible
    only where the take already has a sustained low-energy, unvoiced interval.
    """
    n, marks = _text_edges(text)
    units = .04 + .70 * activity + .26 * smooth(voiced.astype(float), 8)
    progress = np.cumsum(units) / units.sum()
    low = (energy < np.percentile(energy, 85) - 18) & ~voiced
    quiet = binary_closing(low, np.ones(5, dtype=bool))
    gaps = np.flatnonzero(np.diff(np.r_[False, quiet, False])).reshape(-1, 2)
    # A breathy release can be unpitched well before energy reaches the
    # floor; require speech on either side, not a voiced sample at the edge.
    gaps = [(int(a), int(b)) for a, b in gaps if b-a >= 15 and a >= 32 and
            b < len(t)-32 and np.any(voiced[max(0, a-68):a]) and np.any(voiced[b:b+60])]
    result = []
    for a, b in gaps:
        pos = progress[(a+b)//2]
        length = (b-a) * STEP
        # A rolling constant-speed estimate would drift at long pauses.
        def close(chars):
            dist = min([abs(n * pos-i) for i, c in marks if c in chars] or [30])
            return np.exp(-.5 * (dist / min(2.3, .72+.022*n)) ** 2)
        stop, ask, soft = close('。！？!?；;'), close('？?'), close('，,、')
        strength = min(1., length / .48)
        left = min(t[a], 2.4)
        right = min(t[-1]-t[b], 2.4)
        features = np.array([stop, ask, soft, strength, stop*strength, soft*strength,
                             min(1., n/40), pos, min(left, right), left, right,
                             min(len(gaps), 6), min(3, text.count('。')+text.count('？'))])
        result.append((a, b, pos, features))
    return result, progress


def features(t, st, energy, voiced, text):
    x, activity, mask, _ = _features(t, st, energy, voiced, text)
    gaps, progress = _breaths(t, activity, voiced, energy, text)
    # Separate anticipation, release, pitch reset and return to the phrase.
    # The input carries both intonation and Mandarin lexical tones.
    phase = np.zeros((len(t), 8))
    for a, b, _, f in gaps:
        left = np.maximum(t[a]-t, 0)
        right = np.maximum(t-t[b], 0)
        confidence = .25 + .5*f[0] + .25*f[3]
        for i, seconds in enumerate((.095, .31)):
            for side, distance in enumerate((left, right)):
                pulse = np.where(distance > 0, np.exp(-distance/seconds), 0.)
                k = i*2+side
                phase[:, k] = np.maximum(phase[:, k], pulse)
                phase[:, k+4] = np.maximum(phase[:, k+4], pulse * confidence)
    arc = smooth(st, 18)
    envelope = smooth(np.clip(energy - np.percentile(energy, 85), -18, 5), 12)
    stress = envelope - smooth(envelope, 48)
    near_end = np.exp(-(t[-1]-t)/.36)
    extra = np.stack([arc, st-arc, stress, arc*activity, near_end,
                      near_end*float(text.strip().endswith(('？', '?')))], axis=1)
    return np.hstack((x, phase, extra)), activity, mask, gaps, progress


def _range(z):
    return np.ptp(np.percentile(z, (10, 90)))


def _curves(t, st, base, energy, voiced, text, model):
    x, activity, mask, gaps, _ = features(t, st, energy, voiced, text)
    curve = model['curve']
    melody, pace, accent = (x @ curve[:-1] + curve[-1]).T
    old_span, teacher_span, old_arc, teacher_arc, rate_ratio, stress_span = model['style']

    def centred(z):
        return z - np.median(z[mask])

    # Transfer the teacher's phrase-scale movement, NOT her pitch or consonants.
    # Keep the original short contours (lexical tones) and the speaker's key.
    arc = centred(smooth(st, 18))
    learned = centred(smooth(melody, 9))
    own = _range(arc[mask])
    expected = teacher_arc + .42 * (own - old_arc)
    predicted = learned * np.clip(expected / max(.2, _range(learned[mask])), .8, 2.2)
    combined = .62*arc + .38*predicted
    aim = np.clip(expected, own*.92, min(9.0, own*1.8))
    target = combined * np.clip(aim / max(.2, _range(combined[mask])), .86, 1.72)
    desired = teacher_span + .45*(_range(st[mask])-old_span)
    swing = np.clip((desired - _range((st+target-arc)[mask]))/max(4, teacher_span), -.07, .16)
    offset = centred(target - arc + swing*centred(smooth(st, 6)))
    # Don't tug creaky phrase endings or octave errors towards the speaker median.
    offset = 2.65*np.tanh(offset / 2.65) * np.clip((10-np.abs(st))/2., 0., 1.)
    offset = smooth(offset, 3)
    pitch = np.clip(base*2**((st+offset)/12.), 71., 245.)

    # Continuous speaking rate including syllable lengthening at releases.
    # Protect attacks; redistribute time within phrases rather than globally
    # playing an accelerated file. Pacing is separate from low-energy breaths.
    local = smooth(pace, 12)
    local -= np.mean(local[mask])
    duration = 1 + np.clip(local + np.clip(rate_ratio-1, -.045, .035),
                           -.112, .15) * (.36+.64*activity)
    # Moving air and the return to speech occur on the *same* male take.
    # Unvoiced room noise is never boosted. Only scale existing phrase gaps.
    for a, b, _, f in gaps:
        seconds = (b-a)*STEP
        if seconds > 1.15:
            continue
        estimate = float(f @ model['breath'][:-1] + model['breath'][-1])
        trust = min(1., max(0., (seconds-.07)/.08))
        if seconds < .16:
            trust *= f[0]
        shift = np.clip((estimate-seconds)*trust, -.16, .27)
        window = np.minimum(np.arange(b-a), np.arange(b-a)[::-1]) * STEP
        window = np.minimum(window/.025, 1.) * (~voiced[a:b])
        duration[a:b] += np.clip(shift / (max(1., window.sum())*STEP), -.5, 1.6) * window
    duration = smooth(duration, 2.0)
    # Compressor-like levelling would erase the inhale/re-entry contrast.
    emphasis = centred(smooth(accent, 8))
    emphasis *= np.clip(stress_span/max(.2, _range(emphasis[mask])), .5, 1.9)
    gain = 1.85*np.tanh(emphasis/1.85)*smooth(activity, 4)
    return pitch, duration, gain


def apply(samples, rate, text):
    x = np.asarray(samples, dtype=np.float64).reshape(-1)
    if len(x) < .65*rate or len(LETTERS.findall(text)) < 4:
        return x.astype(np.float32)
    sound, original, t, st, base, energy, voiced = _profile(x, rate)
    pitch, duration, db = _curves(t, st, base, energy, voiced, text, calibration())
    return resynthesise(x, rate, sound, original, t, pitch, duration, db)


def continuation(raw, text):
    """The model gets B's own phrase as its only rhythm demonstration."""
    import io
    import wave
    with wave.open(io.BytesIO(raw), 'rb') as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (48000, 1, 2):
            raise ValueError('男声 B 参考录音格式不匹配')
        x = np.frombuffer(wav.readframes(wav.getnframes()), '<i2') / 32768.
    y = apply(x, 48000, text)
    output = io.BytesIO()
    with wave.open(output, 'wb') as wav:
        wav.setparams((1, 2, 48000, len(y), 'NONE', ''))
        wav.writeframes(np.rint(np.clip(y, -1, 1)*32767).astype('<i2').tobytes())
    return output.getvalue()
