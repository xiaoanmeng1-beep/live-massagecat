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

## Windows 应用内更新（从 0.2.2 开始）

- 直播机首次升级：退出旧程序，运行个人完整包 `2CatPrice-Setup-0.2.2-win-x64.exe`，安装到原目录。以后启动时和运行中每 4 小时检查 GitHub 正式 Release，只提示按钮，不自动退出。右下角可随时手动检查；跳过仅隐藏该版本提醒，不影响手动安装。
- 发布下一版：同步修改 package.json 和 package-lock.json 的版本（例如 0.2.3）。在已准备好的 Windows 交叉构建环境先生成最新原生依赖（涉及引擎升级时运行完整构建），再运行 `npm run build:win:update`。用对应标签（如 v0.2.3）在 xiaoanmeng1-beep/live-massagecat 建立草稿 Release，填写更新说明，上传 **2CatPrice-Update-0.2.3-win-x64.exe**（可同时附 .sha256），最后发布为 latest 正式版。推送源码或只打 tag 不触发客户端更新。不要上传个人 Setup 安装包。
- 更新包只包含程序；保留旧安装目录中 data 和 resources/defaults，不带个性化安装种子，不调用模型下载器。它面向已安装的 Windows x64 实例，不是首次安装包。若未来版本变更模型或初始数据库格式，需要另加兼容迁移。
- 版本、说明、精确文件名、大小和 SHA-256 都取自固定仓库的 GitHub Release API。缺少摘要或校验不一致时不运行安装器；说明只按文本展示。此 SHA-256 校验不是 Windows Authenticode 签名。当前项目分发未作代码签名。
- 应用只在“重启并安装”后退出。更新器等旧进程退出，在原目录暂存程序并替换，文件占用等常规替换错误会尝试回滚，安装成功后重开应用。建议在 Windows 普通用户、含空格/中文路径下，用两个不同版本实际验证下载、退出、替换、重启及数据保留后再正式发布。
