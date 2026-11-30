# 自用 Windows x64 在线安装包

发布入口：项目根目录运行 `npm run build:win`（macOS 构建机，使用已准备好的固定工具链）。
不要用旧的全库拷贝脚本做 Windows 发行包。

- Electron 38.8.6 win32-x64 ZIP：`dist/win-tools/downloads/electron-cn.zip`；构建时校验固定 SHA-256。
- CPU 引擎：`dist/win-tools/qwentts` 为 ServeurpersoCom/qwentts.cpp 的 `2edb35f87b709a070b2d5379f77e5c52a1daa585`，ggml 子模块为 `ef4555b7aede4467a5de803b103615e0a5f30dd8`。使用 Zig 0.13.0 的 x86_64-windows-gnu 编译器包装在 `zig-bin/`；CMake 和 Ninja 位于 `toolsvenv/bin/`。编译为 AVX2 / FMA / F16C 单个原生 EXE，不依赖另装 Python。
- 需要 Go、Python 3、项目 npm 依赖，以及原生 NSIS（预备位置 `dist/win-tools/makensis/3.13/`，也支持环境变量 MAKENSIS、NSISDIR）。
- 发行模型版本、文件大小和 SHA-256 以 `app/tts/windows-model.json` 为准。Go 编译时嵌入同一清单（构建入口检查二者相同）。模型下载缓存不进入 EXE。
- 发行默认数据库从允许发布的表新建，而不是复制原 SQLite 文件。公屏图及白名单偏好从临时本地配置副本提取。真实登录态、观众记录、试听草稿不随包。这个安装包带个人配置、学习成果及声音来源，不是空白公版。
- 安装器显示完成之前：校验下载文件、在目标目录用真实 Windows 引擎加载 Base、复制应用。文件不完整时保留下载进度；已校验的模型可复用。卸载仅删除构建时列出的程序文件，保留 data。
- 完整性校验：`verify-installer.py` 验证归档 CRC，并比对解压后每个应用文件、原生引擎、下载器及数据库的 SHA-256。同源码语音测试入口 `worker-smoke.py`，不保存测试音频。
- 真机验收要另测：用普通用户安装到含中文和空格的目录、首次打开、生成及试听、同目录升级后保留操作数据。开发机交叉构建和测试不能代替 Windows 真机测试。
