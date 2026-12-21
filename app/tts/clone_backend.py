"""Clone dispatch. A model change is explicit; never substitute another voice.

Qwen keeps its existing path. VoxCPM2 uses the supplied recording and transcript
together when available, preserving the source's speaking style as well as timbre.
No word-specific replacements, retries, silence removal, or time stretching.
"""
import json
from collections import OrderedDict
from pathlib import Path

def encode_original_reference(model, req, padding_mode='right'):
    # VoxCPM2's output is 48kHz but its reference encoder consumes 16kHz.
    # Use the original WAV and the model's own one-step input conversion, not
    # 24kHz -> 48kHz -> 16kHz (which changes the conditioning and the result).
    import tempfile
    from reference_cache import read_reference_wav
    with tempfile.TemporaryDirectory(prefix='2cat-clone-ref-') as directory:
        file = Path(directory) / 'source.wav'
        file.write_bytes(read_reference_wav(req))
        return model._encode_wav(str(file), padding_mode=padding_mode)


def clone_spec(root):
    root = Path(root)
    config = root / 'clone-backend.json'
    if not config.exists():
        return 'qwen3_tts', root / 'model-base'
    data = json.loads(config.read_text())
    if data.get('version') != 1 or data.get('backend') not in ('qwen3_tts', 'voxcpm2'):
        raise ValueError('语音引擎配置有误，请恢复原配置')
    name = data['backend']
    return name, root / ('model-chat' if name == 'voxcpm2' else 'model-base')


class ControlledClone:
    """Two resident references per worker. Never cache text, seeds or outputs."""
    frames_per_second = 6.25

    def __init__(self):
        self._references = OrderedDict()
        self.source = self.audio = self.features = None

    def generate(self, model, req, options, read_wave, progress, read_features=None):
        if type(model).__module__.split('.')[-2] != 'voxcpm2':
            raise ValueError('聊天语音模型与引擎配置不一致')
        transcript = (req.get('refText') or '').strip()
        padding = 'left' if transcript else 'right'
        source = (req['refDb'], req['refId'], model.sample_rate, padding,
                  tuple(req.get('refWindow') or ()))
        # Each voice database has one active recording. A source replacement
        # or a switch in prompt alignment must invalidate that slot only.
        slot = req['refDb']
        entry = self._references.get(slot)
        if entry is None or entry[0] != source:
            # Failed replacement must not retain the previous person's voice.
            audio = read_wave(req, model.sample_rate)
            # Combined cloning encodes the same WAV with two different patch
            # alignments. Never reuse right-padded features as a left prompt.
            modes = ('right', 'left') if transcript else ('right',)
            features = ({p: read_features(model, req, p) for p in modes}
                        if read_features is not None else {})
            entry = (source, audio, features)
            self._references[slot] = entry
        self._references.move_to_end(slot)
        if len(self._references) > 2:
            self._references.popitem(last=False)
        self.source, self.audio, self.features = entry
        prior_encode = model._encode_wav
        decoder = model.feat_decoder
        prior_sample = decoder.sample
        owned_encode = '_encode_wav' in vars(model)
        owned_sample = 'sample' in vars(decoder)
        count = 0

        def encode(audio, *args, **kwargs):
            if audio is not self.audio:
                return prior_encode(audio, *args, **kwargs)
            mode = kwargs.get('padding_mode', args[0] if args else 'right')
            if mode not in self.features:
                self.features[mode] = prior_encode(audio, *args, **kwargs)
            return self.features[mode]

        def sample(*args, **kwargs):
            nonlocal count
            progress(count)  # also checks cancellation before each audio patch
            result = prior_sample(*args, **kwargs)
            count += 1
            progress(count)
            return result

        try:
            model._encode_wav = encode
            decoder.sample = sample
            # Voice-design instructions are not neutral style metadata: the
            # model prepends them to its input. Do not mix them into cloning.
            # Keep the existing optional-transcript behavior: no transcript
            # means audio-only cloning, not a different person or model.
            conditioning = {'ref_audio': self.audio}
            if transcript:
                conditioning.update(prompt_audio=self.audio, prompt_text=transcript)
            yield from model.generate(**options, **conditioning,
                                      inference_timesteps=10, cfg_value=2.0)
        finally:
            if owned_encode:
                model._encode_wav = prior_encode
            else:
                del model._encode_wav
            if owned_sample:
                decoder.sample = prior_sample
            else:
                del decoder.sample
