import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app/tts'))
from reference_cache import BaseReferenceCache


class Model:
    sample_rate = 24000

    def __init__(self):
        self._icl_cache = {}
        self.extractions = 0

    def extract_speaker_embedding(self, audio, sr=24000):
        self.extractions += 1
        return (audio, sr, self.extractions)


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.model = Model()
        self.cache = BaseReferenceCache()
        self.reads = []
        self.request = dict(refDb='test.sqlite', refId='A', refText='原话')

    def read(self, request, rate):
        self.reads.append((request['refId'], rate))
        return object()

    def prepare(self, request):
        with self.cache.use(self.model, request, self.read) as wave:
            return self.model.extract_speaker_embedding(wave)

    def test_warm_plus_five_quotes_preview_and_transcript(self):
        first = self.prepare(self.request)
        self.model._icl_cache['prompt'] = 1
        for _ in range(6):
            self.assertIs(self.prepare(self.request), first)
        self.assertEqual(self.model._icl_cache, {'prompt': 1})
        for text in ('新原话', ''):
            self.assertIs(self.prepare(dict(self.request, refText=text)), first)
            self.assertFalse(self.model._icl_cache)
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.model.extractions, 1)

    def test_replaced_reference_even_with_identical_transcript(self):
        first = self.prepare(self.request)
        self.model._icl_cache['old'] = 1
        b = dict(self.request, refId='B')
        second = self.prepare(b)
        self.assertIsNot(first, second)
        self.assertIs(second, self.prepare(b))
        self.assertFalse(self.model._icl_cache)
        self.assertEqual(self.reads, [('A', 24000), ('B', 24000)])
        self.assertEqual(self.model.extractions, 2)

    def test_failed_replacement_and_cancellation(self):
        a = self.prepare(self.request)

        def missing(*args):
            raise ValueError('missing')

        with self.assertRaisesRegex(ValueError, 'missing'):
            with self.cache.use(self.model, dict(self.request, refId='B'), missing):
                self.fail('must not yield the old waveform')
        with self.assertRaisesRegex(RuntimeError, 'cancel'):
            with self.cache.use(self.model, self.request, self.read) as wave:
                self.assertIs(self.model.extract_speaker_embedding(wave), a)
                raise RuntimeError('cancel')
        self.assertNotIn('extract_speaker_embedding', vars(self.model))
        self.assertIs(self.prepare(self.request), a)

    def test_unrelated_wave_and_sample_rate_never_hit(self):
        a = self.prepare(self.request)
        with self.cache.use(self.model, self.request, self.read) as wave:
            self.assertIsNot(self.model.extract_speaker_embedding(object()), a)
            self.assertIsNot(self.model.extract_speaker_embedding(wave, 16000), a)
            self.assertIs(self.model.extract_speaker_embedding(wave), a)


if __name__ == '__main__':
    unittest.main()
