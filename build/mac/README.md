# Apple Silicon Mac 公共更新包

在已有项目依赖的 Apple Silicon 构建机运行：

```sh
RELEASE_REF=v0.2.10 CSC_IDENTITY_AUTO_DISCOVERY=false npm run build:mac:release
```

- 默认使用已提交的 `HEAD`，可由 `RELEASE_REF` 固定；不打包未提交修改。
- 默认从项目 `data/valuation.sqlite` 只读提取公共车型目录，也可用 `SEED_SOURCE` 指定输入数据库。
- 新建 seed 仅含 brands、series、models、provinces、cities 及允许的目录时间戳；不复制整库，不含账号、配置、录音、评论或报价。
- 使用当前安装的 Electron arm64 分发，代码签名为 ad-hoc；不查找个人签名证书，也不声称已经公证。
- Mac 使用真实文件资源目录而非 ASAR，确保原生 SQLite 可直接加载初始目录数据库，Python 也能直接执行协议脚本。
- 构建后比对所有打包源文件和指定 Git 提交，实测打包目录数据库合并、检查 Python 脚本位置与 DMG 完整性，并生成 SHA-256。
- 输出 `dist/2CatPrice-VERSION-mac-arm64.dmg` 和同名 `.sha256`。公开发布这两个文件，不上传构建目录中的运行数据。
- 此路径不同于旧 `build:mac` 的个人构建路径。公共发布使用 `build:mac:release`。

## 安装与语音环境

安装说明随 DMG 分发，见 `INSTALL-zh.txt`。保留现有便携数据规则：app 与 data 同级。此包不迁移、改写或上传用户模型/账号数据，不新增 Mac 自动更新行为。

语音由现有 `data/qwen3-tts/.venv/bin/python` 执行 MLX resident 协议。Apple GPU 是 MLX 默认设备；Windows 的 NVIDIA 开关在 Mac 隐藏。首次使用的新机器仍需准备 Python 环境、模型及原有语音辅助脚本；这不是包含模型的全量安装器。

Mac 的 VoxCPM2 原始男声使用 `app/tts/male_prosody.py` 和 `male-prosody-v1.npz`。在已有 NumPy、SciPy 的本机语音环境内安装 `uv pip install --python data/qwen3-tts/.venv/bin/python praat-parselmouth==0.4.6`。在源码目录执行 `data/qwen3-tts/.venv/bin/python -B tests/test_male_prosody.py` 确认三项测试通过且未跳过。未安装 Praat 依赖的旧环境会跳过节奏处理，其他模型仍可使用。
