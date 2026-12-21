"""Phrase-level delivery for the calibrated stock male voice.

The tiny profile was fitted offline on 27 introductions and four matched
quotes. It contains regression coefficients, not recordings or embeddings.
Inference sees just one male take and the text we actually sent to the TTS.
"""
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile
import os
import re

import numpy as np
import parselmouth as pm
from parselmouth.praat import call
from scipy.ndimage import gaussian_filter1d as smooth


STEP = .005
LETTERS = re.compile(r'[a-zA-Z0-9\u4e00-\u9fff]')
MARKS = re.compile(r'[，。！？、,?!;；]|[0-9零〇一二三四五六七八九十百千万两点幺]{2,}')


@lru_cache(maxsize=1)
def calibration():
    path = Path(__file__).with_name('male-prosody-v1.npz')
    with np.load(path, allow_pickle=False) as source:
        model = dict(source)
    expected = {'weight': (76, 3), 'bias': (3,), 'targets': (5,), 'tempo': (2,)}
    if (model.keys() != expected.keys() or
            any(v.shape != expected[k] or not np.isfinite(v).all() for k, v in model.items())):
        raise ValueError('男声节奏参数版本不匹配')
    return model


def _profile(samples, rate):
    sound = pm.Sound(samples, sampling_frequency=rate)
    pitch = sound.to_pitch_ac(time_step=STEP, pitch_floor=71., pitch_ceiling=245.)
    hz = pitch.selected_array['frequency']
    voiced = hz > 0
    if voiced.sum() < 14:
        raise ValueError('音频异常：缺少稳定男声')
    base = np.median(hz[voiced])
    movement = 12 * np.log2(hz[voiced] / base)
    valid = abs(movement) < 11.5
    if not valid.any():
        raise ValueError('音频异常：男声基频不稳定')
    t = np.arange(STEP / 2, len(samples) / rate, STEP)
    c = np.interp(t, pitch.xs()[voiced][valid], movement[valid])
    active = np.interp(t, pitch.xs(), voiced.astype(float)) > .5
    hop = rate // 200
    power = np.mean(samples[:len(samples) // hop * hop].reshape(-1, hop) ** 2, axis=1)
    db = 10 * np.log10(smooth(power, 2) + 1e-9)
    energy = np.interp(t, (np.arange(len(db)) + .5) * STEP, db)
    return sound, pitch, t, c, base, energy, active


def _text_features(c, slow, accent, activity, moment, seconds, text):
    # Soft proximity, not exact word boundaries. Never cut or splice syllables.
    soft, side, end, digits, price = np.zeros((5, len(c)))
    count = max(1, len(LETTERS.findall(text)))
    progress, tempo = moment * count, count / seconds
    for match in MARKS.finditer(text):
        idx, token = match.start(), match.group()
        pos = len(LETTERS.findall(text[:idx]))
        dist = progress - pos
        if token[0] in '，。！？、,?!;；':
            if pos == count:
                continue
            weight = np.exp(-(dist / 1.8) ** 2)
            soft = np.maximum(soft, weight)
            side += weight * dist / 1.8
            if token[0] in '。！？?!':
                end = np.maximum(end, weight)
        else:
            half = len(token) * .5
            window = np.exp(-(np.maximum(0, abs(dist - half) - half) / 1.65) ** 2)
            digits = np.maximum(digits, window)
            if '万' in token and ('到' in text[max(0, idx-2):match.end()+2]
                                  or '块' in text[idx:match.end()+1]):
                price = np.maximum(price, window)
    return [soft, side, end, digits, price, slow * price, np.full(len(c), tempo),
            slow * activity, slow * np.tanh((moment - .5) * 3), accent * slow]


def _features(t, c, energy, voiced, text):
    # This order and the 5 ms frame period are part of the v1 weight format.
    activity = smooth(np.clip((energy - np.percentile(energy, 88) + 26) / 14, 0, 1), 8)
    mask = voiced & (activity > .5)
    if not mask.any() or not (activity > .55).any():
        raise ValueError('音频异常：男声有效片段太短')
    level = np.clip(energy - np.percentile(energy, 82), -30, 5)
    volume = level / 12
    voiced = voiced.astype(float)
    density = smooth(voiced, 18)
    pause = smooth((level < -22).astype(float), 7)
    idx = np.arange(len(t))
    last = (idx - np.maximum.accumulate(np.where(pause > .63, idx, 0))) * STEP
    ahead = (np.minimum.accumulate(np.where(pause > .63, idx, idx[-1])[::-1])[::-1] - idx) * STEP
    slow = smooth(c, 29)
    broad = smooth(np.maximum(energy - np.percentile(energy, 85), -15.), 15)
    accent = broad - smooth(broad, 56)
    units = .18 + .60 * activity + .22 * density
    moment = (np.cumsum(units) - .5 * units) / np.sum(units)
    remaining = t[-1] - t
    features = [slow, smooth(c, 10) - slow, smooth(c, 55), smooth(c, 92),
                np.tanh(slow / 2), slow ** 2 / 5, abs(slow), activity, density, pause,
                accent, volume, smooth(volume, 30), smooth(volume, 80),
                smooth(activity, 65), smooth(density, 62), t / t[-1],
                np.minimum(t, remaining), np.tanh((moment - .5) * 4),
                np.minimum(1, last), np.minimum(1, ahead)]
    for z in (t, remaining, last, ahead):
        features.extend(np.exp(-z / size) for size in (.14, .55, 1.4))
    for z in (slow, accent, activity, density, smooth(volume, 25)):
        for lag in (27, 70):
            features.extend((z[np.maximum(idx-lag, 0)], z[np.minimum(idx+lag, idx[-1])]))
    for z in (c, volume, voiced):
        features.extend(smooth(z, size, order=1) * size for size in (24, 53))
    for z in (moment, 1-moment):
        features.extend(np.exp(-((z - center) / .108) ** 2) for center in (.09, .25, .415))
    features.extend(_text_features(c, slow, accent, activity, moment, t[-1], text))
    features.append(density * slow)
    return np.stack(features, axis=-1), activity, mask, slow


def _timing(t, text, speed, activity, tempo):
    # Preserve the variation within a phrase but avoid stretching long silences.
    rate = len(re.sub('[^a-zA-Z0-9一-龥]', '', text)) / t[-1]
    target = np.clip(tempo[0] * rate + tempo[1], -.05, .05)
    gap = smooth(1 - activity, 21)
    z = .85 * (speed - np.mean(speed))
    velocity = .97 * z + np.tanh(z * 6) * .029
    delta = np.clip(velocity, -.129, .20) * activity + (1 - activity) * np.clip(speed, -.025, .22)
    delta -= np.clip(gap - .57, 0, .43) * (1 - activity) * .34
    delta += target - np.mean(delta)
    return 1 + np.clip(delta, -.135, .22)


def _controls(t, c, base, energy, voiced, text):
    model = calibration()
    x, activity, mask, slow = _features(t, c, energy, voiced, text)
    p, speed, gain = (x @ model['weight'] + model['bias']).T

    def center(z):
        return z - np.median(z[mask])

    def span(z):
        return np.ptp(np.percentile(z[mask], [10, 90]))

    def adapt(z, desired, lo, hi):
        return z * np.clip(desired / max(.05, span(z)), lo, hi)

    # Keep the male register and rapid lexical tones; shape just the slower arc.
    slope, intercept, _, gain_span, _ = model['targets']
    target = np.clip(slope * span(slow) + intercept, 2.35, 8.6)
    predicted = adapt(center(smooth(p, 11)), target, .84, 2.65)
    own = adapt(center(slow), target, .9, 1.95)
    arc = adapt(.35 * predicted + .65 * own, target * .86, .64, 1.55)
    shift = .76 * arc - .46 * slow + .11 * smooth(c, 10)
    shift -= np.median(shift[activity > .55])
    change = 3.2 * np.tanh(shift / 3.2) + np.clip(.14 * (c - slow), -.45, .45)
    change *= np.clip((c + 10) / 3, 0., 1.) * np.clip((10 - c) / 3, 0., 1.)
    hz = np.clip(base * 2 ** ((c + change) / 12), 74, 213)
    duration = _timing(t, text, smooth(speed, 9), activity, model['tempo'])
    db = np.clip(adapt(center(smooth(gain, 9)), gain_span, .88, 2.2), -1.6, 1.6) * activity
    return hz, duration, db


def _tier(name, seconds, times, values):
    # Praat bulk input: two short numeric curves, never audio or text.
    # Use the system temp directory, NOT the read-only signed application.
    # Windows locks a delete-on-close handle against Praat's second open.
    # The bundled 3.12 runtime deletes these tiers when the context exits.
    opts = {'delete_on_close': False} if os.name == 'nt' else {}
    with NamedTemporaryFile('w', encoding='ascii', suffix='.' + name, **opts) as tmp:
        tmp.write(f'File type = "ooTextFile"\nObject class = "{name}"\n\n0\n{seconds:.10f}\n{len(times)}\n')
        tmp.writelines('%.8f\n%.8f\n' % pair for pair in zip(times, values))
        tmp.flush()
        return pm.read(tmp.name)


def apply(samples, rate, text):
    x = np.asarray(samples, dtype=np.float64)
    sound, original, t, c, base, energy, voiced = _profile(x, rate)
    pitch, duration, db = _controls(t, c, base, energy, voiced, text)
    seconds = len(x) / rate
    edit = call([sound, original], 'To Manipulation')
    call([_tier('PitchTier', seconds, t, pitch), edit], 'Replace pitch tier')
    call([_tier('DurationTier', seconds, t[::4], duration[::4]), edit], 'Replace duration tier')
    y = call(edit, 'Get resynthesis (overlap-add)').values.ravel().copy()
    at = np.cumsum(duration) * STEP - STEP / 2
    y *= np.interp(np.arange(len(y)) / rate, at, 10 ** (db / 20))
    y *= min(.81 / (np.max(abs(y)) + 1e-9), np.std(x) / (np.std(y) + 1e-9))
    if not np.isfinite(y).all() or abs(y).max() < .002:
        raise ValueError('音频异常：空音频')
    return y.astype(np.float32)
