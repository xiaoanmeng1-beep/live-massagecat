@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title 2CatPrice Voice Diagnostic
pushd "%~dp0" || exit /b 1
if not exist "voice-check.cjs" goto unpack
set "APPROOT="
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\2CatPrice" /v InstallDir 2^>nul ^| findstr /i "REG_SZ"') do set "APPROOT=%%B"
if exist "%APPROOT%\2CatPrice.exe" goto found
set "APPROOT=%LOCALAPPDATA%\Programs\2CatPrice"
if exist "%APPROOT%\2CatPrice.exe" goto found
echo 没找到安装目录。请粘贴包含 2CatPrice.exe 的文件夹路径，然后回车。
set /p "APPROOT=> "
set "APPROOT=%APPROOT:"=%"
if not exist "%APPROOT%\2CatPrice.exe" goto missing
:found
set "DIAG_REPORT=%~dp0VoiceDiag-%RANDOM%-%RANDOM%.txt"
echo Windows voice diagnostic > "%DIAG_REPORT%" 2>nul
if errorlevel 1 goto readonly
set "ELECTRON_RUN_AS_NODE=1"
set "NODE_OPTIONS="
echo 正在采集，不会停止应用或启动第二个模型。请让直播正常收到新车报价。
"%APPROOT%\2CatPrice.exe" "%~dp0voice-check.cjs" live
echo.
echo 现场阶段已结束。若想一次查清首次加载、合成和解码耗时，请保留此窗口。
echo 方便时正常退出估价应用（会断开采集），然后按 Y 开始独立对照。
echo 如果还在直播，按 N 只保留现场报告；也可以等到下播后再按 Y。

:benchchoice
choice /C YN /N /M "[Y / N] "
if not "%errorlevel%"=="1" goto done
"%APPROOT%\2CatPrice.exe" "%~dp0voice-check.cjs" bench
if not "%errorlevel%"=="4" goto done
echo 原应用仍在后台。处理后按 Y 重试独立对照，或按 N 保存现有报告。
goto benchchoice
:done
echo.
echo 请只发回这个报告：
echo "%DIAG_REPORT%"
goto end
:unpack
echo 请先完整解压 ZIP，让 Start.cmd 和 voice-check.cjs 放在同一目录。
goto end
:missing
echo 没有找到 2CatPrice.exe，未执行诊断。
goto end
:readonly
echo 当前目录不可写。请把诊断包解压到桌面后重试。
:end
pause
popd
endlocal
