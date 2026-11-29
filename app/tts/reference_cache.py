"""One reference per resident Base model, in memory only. Workers run jobs serially."""
from contextlib import contextmanager


def read_reference(req, rate):
    import sqlite3
    from pathlib import Path
    import miniaudio
    import mlx.core as mx
    import numpy as np

    uri = Path(req["refDb"]).resolve().as_uri() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    try:
        row = con.execute("SELECT wav FROM voice_source WHERE slot=1 AND id=?", (req["refId"],)).fetchone()
    finally:
        con.close()
    if row is None:
        raise ValueError("参考录音已更换，请使用当前声音来源")
    decoded = miniaudio.decode(row[0], output_format=miniaudio.SampleFormat.FLOAT32,
                               nchannels=1, sample_rate=rate)
    return mx.array(np.asarray(decoded.samples, dtype=np.float32))


class BaseReferenceCache:
    def __init__(self):
        self.source = self.transcript = self.wave = self.embedding = None

    @contextmanager
    def use(self, model, req, read_wave):
        rate = model.sample_rate
        source = (req["refDb"], req["refId"], rate)
        transcript = req.get("refText") or None
        if self.source != source:
            # Commit together. A failed replacement must never use the previous voice.
            wave = read_wave(req, rate)
            self.source, self.wave, self.embedding = source, wave, None
            model._icl_cache.clear()
        elif transcript != self.transcript:
            # ICL tokens depend on the words; the waveform and speaker do not.
            model._icl_cache.clear()
        self.transcript = transcript

        # mlx-audio uses this method in both audio-only and transcript modes.
        # Scope the adapter to this generator, not the installed Python package.
        extract = model.extract_speaker_embedding
        had_override = "extract_speaker_embedding" in vars(model)

        def cached(audio, sr=24000):
            if audio is not self.wave or sr != rate:
                return extract(audio, sr)
            if self.embedding is None:
                self.embedding = extract(audio, sr)
            return self.embedding

        model.extract_speaker_embedding = cached
        try:
            yield self.wave
        finally:
            if had_override:
                model.extract_speaker_embedding = extract
            else:
                del model.extract_speaker_embedding
