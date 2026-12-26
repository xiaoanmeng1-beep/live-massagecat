"""Stage the pinned single-take male prosody runtime outside app.asar, strictly offline."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import zipfile

HERE = Path(__file__).resolve().parent


def stage(pkgs, source, destination):
    destination.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((HERE / 'prosody-lock.json').read_text())
    for item in manifest:
        name = item['name']
        if Path(name).name != name:
            raise ValueError('Invalid package name')
        archive = pkgs / name
        if (archive.stat().st_size != item['size'] or
                hashlib.sha256(archive.read_bytes()).hexdigest() != item['sha256']):
            raise ValueError('Unexpected voice runtime: ' + name)
        with zipfile.ZipFile(archive) as package:
            folder = destination / 'packages' if name.endswith('.whl') else destination
            for f in package.infolist():
                parts = Path(f.filename).parts
                if f.is_dir() or any(c in ('tests', '__pycache__') for c in parts):
                    continue
                if Path(f.filename).is_absolute() or '..' in parts or '\\' in f.filename:
                    raise ValueError('Invalid package path')
                # Keep each wheel's native libraries and redistribution notices.
                package.extract(f, folder)
    # Parselmouth needs the same C++ runtime already redistributed with NumPy.
    runtime, = (destination / 'packages/numpy.libs').glob('msvcp140-*.dll')
    shutil.copyfile(runtime, destination / 'msvcp140.dll')
    (destination / 'python312._pth').write_text('python312.zip\n.\npackages\n', encoding='ascii')
    for name in ['male_prosody.py', 'male-prosody-v1.npz',
                 'male_b_prosody.py', 'male-b-delivery-v2.npz']:
        shutil.copyfile(source / name, destination / name)
    shutil.copyfile(HERE / 'prosody-worker.py', destination / 'prosody-worker.py')
    for name in ['python.exe', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll',
                 'packages/parselmouth.cp312-win_amd64.pyd', 'packages/numpy/__init__.py',
                 'packages/scipy/ndimage/__init__.py']:
        if not (destination / name).is_file():
            raise ValueError('Missing voice runtime: ' + name)


if __name__ == '__main__':
    stage(*map(Path, sys.argv[1:4]))
