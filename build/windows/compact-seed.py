"""Make a private, lossless Setup resource from the already sanitised Windows seed.

Pillow and FFmpeg run on the build Mac only. Never read the active user database.
"""
import base64
import hashlib
import io
import itertools
import json
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

from PIL import Image


MEDIA = ('vehicle_photos', 'voice_scene_audio')


def readonly(path):
    return path.as_uri() + '?mode=ro&immutable=1'


def make_core(src, target):
    # Recreate the non-media tables, including explicit rowids. VACUUM alone
    # may renumber them, changing the order used to resolve vehicle matches.
    with closing(sqlite3.connect(target.as_uri(), uri=True)) as db:
        db.execute('ATTACH DATABASE ? AS src', (readonly(src),))
        db.execute('PRAGMA foreign_keys=OFF')
        db.execute('BEGIN')
        for kind, name, sql in db.execute(
                'SELECT type,name,sql FROM src.sqlite_master WHERE sql IS NOT NULL ORDER BY rowid').fetchall():
            if kind not in ('table', 'index'):
                raise ValueError('Unexpected object in installation seed')
            db.execute(sql)
            if kind == 'table' and name not in MEDIA:
                table = '"' + name.replace('"', '""') + '"'
                cols = ','.join('"' + c[1].replace('"', '""') + '"'
                                for c in db.execute(f'PRAGMA main.table_info({table})'))
                db.execute(f'INSERT INTO main.{table}(rowid,{cols}) SELECT rowid,* FROM src.{table}')
        for prop in ('user_version', 'application_id'):
            value = db.execute('PRAGMA src.' + prop).fetchone()[0]
            db.execute(f'PRAGMA main.{prop}={value}')
        db.commit()


def pixels_match(left, right):
    with Image.open(io.BytesIO(left)) as a, Image.open(io.BytesIO(right)) as b:
        return a.size == b.size and a.convert('RGBA').tobytes() == b.convert('RGBA').tobytes()


def pack_photo(entry):
    mime, data = entry
    if mime == 'data:image/png;base64':
        with Image.open(io.BytesIO(data)) as image:
            if image.format == 'PNG' and not image.info and image.mode in ('RGB', 'RGBA'):
                buf = io.BytesIO()
                image.save(buf, format='WEBP', lossless=True, quality=100, method=4, exact=True)
                candidate = buf.getvalue()
                if len(candidate) < len(data) and pixels_match(data, candidate):
                    return 'data:image/webp;base64', candidate
    return mime, data


def pack_voice(entry):
    work, row, clip, wav = entry
    name = 'v/' + str(row)
    header = b''
    data = wav
    # Preserve any future non-standard WAV as-is. Never normalise, resample
    # or re-encode channels we do not know how to reproduce bit-for-bit.
    if (len(wav) > 44 and len(wav) % 2 == 0 and wav[:4] == b'RIFF'
            and wav[8:16] == b'WAVEfmt ' and wav[36:40] == b'data'
            and struct.unpack_from('<IHHIIHH', wav, 16) ==
            (16, 1, 1, 48000, 96000, 2, 16)
            and struct.unpack_from('<I', wav, 40)[0] == len(wav) - 44):
        # FLAC needs a seekable output for its sample count (Praat reads it).
        dest = work / (str(row) + '.flac')
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 's16le', '-ar', '48000',
                        '-ac', '1', '-i', 'pipe:0', '-c:a', 'flac', '-compression_level', '8',
                        '-bitexact', '-metadata_header_padding', '0', str(dest)],
                       input=wav[44:], check=True)
        compressed = dest.read_bytes()
        dest.unlink()
        if len(compressed) + 44 < len(wav):
            header, data = wav[:44], compressed
    return [row, clip, name, header.hex(), hashlib.sha256(wav).hexdigest()], data


def batches(seq, size=48):
    iterator = iter(seq)
    while chunk := list(itertools.islice(iterator, size)):
        yield chunk


def pack(src, out):
    if src == out:
        raise ValueError('Seed and output must be different')
    photos, voices, unique = [], [], {}
    with tempfile.TemporaryDirectory(dir=out.parent, prefix='compact-') as folder:
        work = Path(folder)
        core = work / 'catalog.sqlite'
        make_core(src, core)
        archive = work / 'seed.zip'
        with closing(sqlite3.connect(readonly(src), uri=True)) as db, \
                zipfile.ZipFile(archive, 'x') as z, ThreadPoolExecutor(max_workers=4) as pool:
            z.write(core, 'catalog.sqlite', compress_type=zipfile.ZIP_LZMA)
            audio = db.execute('SELECT rowid,clip,wav FROM voice_scene_audio ORDER BY rowid')
            for batch in batches((work, *r) for r in audio):
                for meta, data in pool.map(pack_voice, batch):
                    z.writestr(meta[2], data)
                    voices.append(meta)
            images = db.execute('SELECT rowid,image_url,image_data FROM vehicle_photos ORDER BY rowid')
            for batch in batches(images):
                queued = []
                for row, url, uri in batch:
                    mime, b64 = uri.split(',', 1)
                    raw = base64.b64decode(b64, validate=True)
                    key = (mime, hashlib.sha256(raw).digest())
                    if key not in unique:
                        unique[key] = ('p/' + str(row), pool.submit(pack_photo, (mime, raw)))
                    queued.append((row, url, key))
                for row, url, key in queued:
                    name, result = unique[key]
                    if not isinstance(result, str):
                        result, binary = result.result()
                        unique[key] = (name, result)
                        z.writestr(name, binary)
                    photos.append([row, url, name, result])
            index = {'version': 1, 'photos': photos, 'voices': voices}
            z.writestr('index.json', json.dumps(index, separators=(',', ':')), zipfile.ZIP_DEFLATED)
        archive.replace(out)
    print(f'Compact: {len(voices)} clips, {len(photos)} photos ({len(unique)} distinct), {out.stat().st_size} bytes.')


def verify(src, output):
    with closing(sqlite3.connect(readonly(src), uri=True)) as a, \
            closing(sqlite3.connect(readonly(output), uri=True)) as b:
        schema = 'SELECT name,sql FROM sqlite_master ORDER BY name'
        if a.execute(schema).fetchall() != b.execute(schema).fetchall():
            raise ValueError('Restored schema mismatch')
        if b.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('Restored database is corrupt')
        counts = {}
        for name, in a.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            query = 'SELECT rowid,* FROM "' + name.replace('"', '""') + '" ORDER BY rowid'
            counts[name] = 0
            for left, right in itertools.zip_longest(a.execute(query), b.execute(query)):
                counts[name] += 1
                if left == right:
                    continue
                if name == 'vehicle_photos' and left and right and left[:2] == right[:2] \
                        and right[2].startswith('data:image/webp;base64,') and pixels_match(
                            *(base64.b64decode(r[2].split(',', 1)[1], validate=True) for r in (left, right))):
                    continue
                raise ValueError(f'Restored data mismatch in {name}, record #{counts[name]}')
        print('Verified full restore (byte-identical WAVs, pixel-identical photos):', json.dumps(counts))


def build(src, out):
    pack(src, out)
    python = os.environ.get('VOICE_PYTHON') or Path(__file__).resolve().parents[2] / 'data/qwen3-tts/.venv/bin/python'
    with out.open('rb') as f:
        digest = hashlib.file_digest(f, 'sha256').hexdigest()
    with tempfile.TemporaryDirectory(dir=out.parent, prefix='安装验证 ') as folder:
        result = Path(folder) / 'catalog-seed.sqlite'
        subprocess.run([python, '-I', '-B', Path(__file__).with_name('restore-seed.py'),
                        out, result, digest], check=True)
        verify(src, result)


if __name__ == '__main__':
    os.umask(0o077)
    {'pack': pack, 'verify': verify, 'build': build}[sys.argv[1]](*(Path(f).resolve() for f in sys.argv[2:]))
