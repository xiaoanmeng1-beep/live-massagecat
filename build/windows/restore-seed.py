"""Installer-only helper. Run using the bundled voice runtime, never during playback."""
import base64
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import zipfile


def restore(archive, dest, expected_sha):
    if dest.name != 'catalog-seed.sqlite':
        raise ValueError('Not an installation seed')
    with archive.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != expected_sha:
            raise ValueError('Incorrect seed digest')
    # These are the same offline libraries used by the Windows voice worker.
    os.environ['OPENBLAS_NUM_THREADS'] = os.environ['OMP_NUM_THREADS'] = '1'
    import numpy as np
    import parselmouth as pm

    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix='seed-') as directory:
        db_file = Path(directory) / 'new.sqlite'
        audio = Path(directory) / 'clip.flac'
        with zipfile.ZipFile(archive) as z:
            index = json.loads(z.read('index.json'))
            if index['version'] != 1:
                raise ValueError('Unsupported seed version')
            # No archive names are used as filesystem paths.
            with z.open('catalog.sqlite') as src, db_file.open('xb') as out:
                shutil.copyfileobj(src, out, length=1 << 20)
            with closing(sqlite3.connect(db_file)) as db:
                db.execute('PRAGMA journal_mode=DELETE')
                db.execute('BEGIN')
                for row, url, key, prefix in index['photos']:
                    data = prefix + ',' + base64.b64encode(z.read(key)).decode('ascii')
                    db.execute('INSERT INTO vehicle_photos(rowid,image_url,image_data) VALUES(?,?,?)',
                               (row, url, data))
                for row, clip, key, header, digest in index['voices']:
                    wav = z.read(key)
                    if header:
                        audio.write_bytes(wav)
                        sound = pm.Sound(str(audio))
                        if sound.n_channels != 1 or sound.sampling_frequency != 48000:
                            raise ValueError('Unexpected FLAC format')
                        pcm = np.rint(sound.values[0] * 32768).astype('<i2').tobytes()
                        wav = bytes.fromhex(header) + pcm
                    if hashlib.sha256(wav).hexdigest() != digest:
                        raise ValueError('WAV integrity check failed')
                    db.execute('INSERT INTO voice_scene_audio(rowid,clip,wav) VALUES(?,?,?)',
                               (row, clip, wav))
                db.commit()
                if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                    raise ValueError('Seed integrity check failed')
        # Never write to data/valuation.sqlite. Leave the previous seed intact
        # if decoding, checking, or writing the new seed fails.
        db_file.replace(dest)
    print('Restored %d WAVs and %d photos.' % (len(index['voices']), len(index['photos'])))


if __name__ == '__main__':
    try:
        restore(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    except Exception as exc:
        print('Seed restoration failed: ' + type(exc).__name__)
        sys.exit(1)
