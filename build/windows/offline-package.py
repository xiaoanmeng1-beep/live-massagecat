"""Personal Windows kit. Never use this archive as a GitHub Release asset."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / 'dist'


def digest(stream) -> str:
    h = hashlib.sha256()
    while chunk := stream.read(2 ** 20):
        h.update(chunk)
    return h.hexdigest()


def package(dist: Path, version: str, models: list[dict]) -> Path:
    setup = dist / f'2CatPrice-Setup-{version}-win-x64.exe'
    expected = {setup.name: setup.with_suffix('.exe.sha256').read_text().split()[0]}
    sources = {setup.name: setup}
    for model in models:
        name = model['name']
        if Path(name).name != name or not name.endswith('.gguf') or '\\' in name:
            raise ValueError('Bad model path')
        source = dist / 'win-tools' / 'model-validation' / name
        if source.stat().st_size != model['size']:
            raise ValueError('Model size mismatch: ' + name)
        sources['models/' + name] = source
        expected['models/' + name] = model['sha256']
    note = f"""2CatPrice {version} · Windows 10 / 11 64 位个人安装包

1. 在新电脑上右键这个 ZIP，选择“全部解压”。请勿只复制 exe，models 应当和安装程序放在一起。
2. 退出旧版 2CatPrice，再双击 {setup.name}。建议安装盘预留 10 GB。
3. 语音模型随包附带。模型文件齐全时可离线安装；估价、直播、豆包等在线功能仍需联网。
4. 首次启动后检查估价账号并重新登录。豆包要在新电脑上安装、登录并选定对话。飞书机器人如需使用请在新机重新配置。
5. NVIDIA 显卡请先安装匹配的官方驱动。开播前先试播一条报价，检查输出设备和音量。

此包只供本人迁移使用，含账号资料、声源、录音和业务设置，切勿上传到公开仓库或转发。
首次安装会带入初始数据，现有数据库不会被覆盖。仅更新程序请使用专用 Update 包。
"""
    extra = {
        '安装说明.txt': note.replace('\n', '\r\n').encode('utf-8-sig'),
        'SHA256SUMS.txt': ''.join(f'{h}  {name}\r\n' for name, h in expected.items()).encode('ascii'),
    }
    target = dist / f'2CatPrice-{version}-Windows-x64-Offline.zip'
    # No directory walk: unexpected files and private build logs stay outside.
    with tempfile.TemporaryDirectory(dir=dist) as tmpdir:
        tmp = Path(tmpdir) / target.name
        with zipfile.ZipFile(tmp, 'x', compression=zipfile.ZIP_STORED, allowZip64=True) as z:
            for arcname, source in sources.items():
                z.write(source, arcname)
            for name, data in extra.items():
                z.writestr(name, data)
        with zipfile.ZipFile(tmp) as z:
            if sorted(z.namelist()) != sorted([*expected, *extra]):
                raise ValueError('Archive content mismatch')
            for name, sha in expected.items():
                with z.open(name) as stream:
                    if digest(stream) != sha:
                        raise ValueError('Digest mismatch: ' + name)
            for name, data in extra.items():
                if z.read(name) != data:
                    raise ValueError('Bad documentation: ' + name)
        with tmp.open('rb') as f:
            sha = digest(f)
        tmp.chmod(0o600)
        os.replace(tmp, target)
        target.with_suffix('.zip.sha256').write_text(f'{sha}  {target.name}\n', encoding='ascii')
    return target


if __name__ == '__main__':
    os.umask(0o077)
    version = json.loads((ROOT / 'package.json').read_text())['version']
    models = json.loads((ROOT / 'build/windows/fetch/models.json').read_text())['files']
    output = package(DIST, version, models)
    print(f'Offline kit verified: {output} ({output.stat().st_size} bytes)')
