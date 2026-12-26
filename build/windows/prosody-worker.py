"""Resident Windows companion. One completed male WAV in, one reshaped WAV out.

Only the voice rhythm model is loaded here. No second TTS pass or disk audio.
"""
import base64
import io
import json
import os
import sys
import wave

os.environ['OPENBLAS_NUM_THREADS'] = '1'
os.environ['OMP_NUM_THREADS'] = '1'

import numpy as np
from male_prosody import apply, calibration


def shape(data, text, profile='single-v1'):
    if profile == 'paired-b-v2':
        from male_b_prosody import apply as process
    elif profile == 'single-v1':
        process = apply
    else:
        raise ValueError('未知男声节奏版本')
    with wave.open(io.BytesIO(data), 'rb') as stream:
        rate = stream.getframerate()
        if (stream.getnchannels(), stream.getsampwidth(), rate) != (1, 2, 24000):
            raise ValueError('音频异常：预期 24 kHz 单声道 PCM')
        samples = np.frombuffer(stream.readframes(stream.getnframes()), dtype='<i2')
    shaped = process(samples.astype(np.float64) / 32768., rate, text)
    result = io.BytesIO()
    with wave.open(result, 'wb') as stream:
        stream.setparams((1, 2, rate, 0, 'NONE', ''))
        stream.writeframes(np.rint(np.clip(shaped, -1, 1) * 32767).astype('<i2').tobytes())
    return result.getvalue()


def run():
    calibration()
    for line in sys.stdin.buffer:
        key = None
        try:
            request = json.loads(line)
            key = request['id']
            audio = shape(base64.b64decode(request['wav'], validate=True), request['text'],
                          request.get('profile', 'single-v1'))
            reply = {'id': key, 'wav': base64.b64encode(audio).decode('ascii')}
        except Exception as exc:
            # Never include input or paths in the diagnostic channel.
            reason = str(exc) if str(exc).startswith('音频异常：') else '男声语调处理失败：' + type(exc).__name__
            reply = {'id': key, 'error': reason}
        print(json.dumps(reply, ensure_ascii=True, separators=(',', ':')), flush=True)


if __name__ == '__main__':
    run()
