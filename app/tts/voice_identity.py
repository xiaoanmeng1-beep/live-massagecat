"""Optional, local speaker consistency check for the Mac conversation engine.

The existing Qwen Base checkpoint includes a small speaker encoder. Use only
that part, not a second synthesizer. Never retain generated speech or text.
The waveform checks run independently on both Mac and Windows.
"""
import json
import math
from collections import OrderedDict


def speaker_weights(path):
    # The installed safetensors Python adapter cannot return BF16 tensors on
    # this MLX build. Read only the encoder ranges (~24 MB of a 1.5 GB file).
    import mlx.core as mx
    import numpy as np
    weights = {}
    with path.open('rb') as f:
        header = int.from_bytes(f.read(8), 'little')
        if not 1 < header <= 8 * 1024 * 1024:
            raise ValueError('invalid voice encoder header')
        index = json.loads(f.read(header))
        start = f.tell()
        remaining = 40 * 1024 * 1024
        for key, item in index.items():
            if not key.startswith('speaker_encoder.'):
                continue
            first, end = item['data_offsets']
            shape = item['shape']
            size = end - first
            if (item['dtype'] != 'BF16' or first < 0 or not 0 < size <= remaining
                    or not all(isinstance(n, int) and n > 0 for n in shape)
                    or size != math.prod(shape) * 2):
                raise ValueError('unsupported voice encoder')
            remaining -= size
            f.seek(start + first)
            data = np.fromfile(f, dtype='<u2', count=size // 2)
            weights[key] = mx.array(data, dtype=mx.uint16).view(mx.bfloat16).reshape(shape)
    return weights


def drifted(whole, windows):
    # Calibrated on the 24 kHz Qwen3 speaker encoder only. A single vowel,
    # short pause or final pitch change is not evidence of a different voice.
    if whole < .950:
        return True
    return any(max(a, b) < .940 for a, b in zip(windows, windows[1:]))


class VoiceIdentity:
    def __init__(self, root):
        import mlx.core as mx
        from mlx_audio.tts.models.qwen3_tts.config import Qwen3TTSSpeakerEncoderConfig
        from mlx_audio.tts.models.qwen3_tts.speaker_encoder import Qwen3TTSSpeakerEncoder
        base = root / 'model-base'
        config = json.loads((base / 'config.json').read_text())
        if (config.get('model_type') != 'qwen3_tts' or config.get('tts_model_type') != 'base'
                or config['speaker_encoder_config'].get('sample_rate') != 24000):
            raise ValueError('unsupported voice encoder')
        enc = Qwen3TTSSpeakerEncoder(Qwen3TTSSpeakerEncoderConfig(**config['speaker_encoder_config']))
        weights = speaker_weights(base / 'model.safetensors')
        enc.load_weights(list(enc.sanitize(weights).items()), strict=True)
        enc.eval()
        mx.eval(enc.parameters())
        self.speaker_encoder = enc
        self.references = OrderedDict()

    def vector(self, samples):
        import mlx.core as mx
        import numpy as np
        from mlx_audio.tts.models.qwen3_tts.qwen3_tts import Model
        v = Model.extract_speaker_embedding(self, mx.array(samples)).astype(mx.float32).reshape(-1)
        return np.asarray(v / mx.linalg.norm(v))

    def reference_vector(self, req, read_reference):
        # One immutable source per slot, with an independent LRU for each worker.
        key = (req['refDb'], req['refId'])
        if key not in self.references:
            # A short, aligned pronunciation prompt must not become its own
            # judge. Compare to the complete, immutable speaker recording.
            source = {k: v for k, v in req.items() if k != 'refWindow'}
            ref = self.vector(read_reference(source, 24000))
            self.references[key] = ref
            if len(self.references) > 2:
                self.references.popitem(last=False)
        self.references.move_to_end(key)
        return self.references[key]

    def compare(self, req, samples, rate, read_reference):
        import numpy as np
        from scipy.signal import resample_poly
        ref = self.reference_vector(req, read_reference)
        x = resample_poly(np.asarray(samples, dtype=np.float32), 24000, rate)
        # Bound peak memory and work for long scripts. These are analysis
        # windows on one finished take, never separate synthesis/playback.
        n = int(2.4 * 24000)
        if len(x) > 6 * n:
            offsets = np.linspace(0, len(x) - n, 6, dtype=int)
            full = np.concatenate([x[i:i+n] for i in offsets])
        else:
            full = x
        whole = float(self.vector(full) @ ref)
        windows = []
        if len(x) >= 2 * n:
            count = min(9, 1 + math.ceil((len(x) - n) / (n // 2)))
            for i in np.linspace(0, len(x) - n, count, dtype=int):
                part = x[i:i+n]
                windows.append(float(self.vector(part) @ ref) if np.mean(part * part) > 1e-5 else 1.)
        return whole, windows
