Unicode true
ManifestSupportedOS all
RequestExecutionLevel user
!include MUI2.nsh
!include WinVer.nsh
!include x64.nsh
!include LogicLib.nsh
!include FileFunc.nsh
Name "2CatPrice 直播估价"
OutFile "${SETUP}"
InstallDir "$LOCALAPPDATA\Programs\2CatPrice"
InstallDirRegKey HKCU "Software\2CatPrice" "InstallDir"
SetCompressor zlib
SetOverwrite on
ShowInstDetails show
VIProductVersion "${RELEASE_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "2CatPrice 直播估价"
VIAddVersionKey /LANG=2052 "FileDescription" "2CatPrice 在线模型安装包"
VIAddVersionKey /LANG=2052 "FileVersion" "${RELEASE_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "2CatPrice"
!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装 2CatPrice 直播估价"
!define MUI_WELCOMEPAGE_TEXT "选择安装目录后，将自动下载约 1.58 GB 的 Qwen3-TTS 1.7B Base 语音模型，并校验两个文件的 SHA-256。已有且校验通过的模型会直接复用。请预留至少 4 GB 可用空间。"
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择当前账号可写的安装目录。车型、学习模型、语音和设置均保存在安装位置下。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\2CatPrice.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开直播估价"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_TEXT "应用已安装，1.7B Base 模型已通过文件校验和引擎加载检查。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Var VoiceProfile
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "需要 64 位 Windows 10 或 Windows 11。"
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "本版本需要 Windows 10 或更新版本。"
    Abort
  ${EndIf}
FunctionEnd
Section
  ; Data and models are intentionally never uninstall targets.
  AddSize 2000000
  SetShellVarContext current
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=model-fetch.exe "${FETCHER}"
  ; Probe the CPU before the large download, without touching the old install.
  File /oname=voice-probe.exe "${PROGRAM}/resources/voice-win/valuation-voice.exe"
  File /oname=voice-compat.dll "${PROGRAM}/resources/voice-win/voice-compat.dll"
  File /oname=voice-fast.dll "${PROGRAM}/resources/voice-win/voice-fast.dll"
  nsExec::ExecToStack '"$PLUGINSDIR\voice-probe.exe" --cpu-profile'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 profileFail
  StrCmp $1 "compat-x64" 0 +3
    StrCpy $VoiceProfile "兼容版（compat-x64）"
    Goto probe
  StrCmp $1 "fast-avx2" 0 profileFail
    StrCpy $VoiceProfile "快速版（fast-avx2）"
    Goto probe
  profileFail:
    MessageBox MB_ICONSTOP "语音引擎启动检查失败（$0）。请查看安装详情。"
    Goto fail
  probe:
  DetailPrint "已选择语音引擎：$VoiceProfile"
  nsExec::ExecToLog '"$PLUGINSDIR\voice-probe.exe" --version'
  Pop $0
  StrCmp $0 "0" writable
    MessageBox MB_ICONSTOP "语音引擎 $VoiceProfile 启动失败（$0）。请查看安装详情中的 Windows 错误。"
    Goto fail
  writable:
    ClearErrors
    CreateDirectory "$INSTDIR\data\qwen3-tts"
    GetTempFileName $1 "$INSTDIR\data\qwen3-tts"
    IfErrors writeFail
    Delete "$1"
    Goto download
  writeFail:
    MessageBox MB_ICONSTOP "所选目录不可写，请重新启动安装包并选择当前用户可写的目录。"
    Goto fail
  download:
    DetailPrint "正在下载并校验 1.7B Base 模型（已通过校验的文件将复用）……"
    nsExec::ExecToLog '"$PLUGINSDIR\model-fetch.exe" "$INSTDIR\data\qwen3-tts"'
    Pop $0
    StrCmp $0 "0" load
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "模型下载或校验失败，安装尚未完成。请检查网络和磁盘空间；点“重试”将继续下载。" IDRETRY download
    Goto fail
  load:
    SetOutPath "$INSTDIR\data\qwen3-tts"
    DetailPrint "正在用 Windows 语音引擎加载模型……"
    nsExec::ExecToLog '"$PLUGINSDIR\voice-probe.exe" --check-model'
    Pop $0
    StrCmp $0 "0" checkRunning
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "模型文件校验已通过，但 $VoiceProfile 加载失败（$0）。请先关闭占内存的软件再重试；如仍失败，请保留安装详情。" IDRETRY load
    Goto fail
  checkRunning:
    IfFileExists "$INSTDIR\2CatPrice.exe" 0 installFiles
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\2CatPrice.exe", i 0x40000000, i 0, p 0, i 3, i 128, p 0)p.r0'
    IntPtrCmp $0 -1 inUse
    System::Call 'kernel32::CloseHandle(p r0)'
    Goto installFiles
  inUse:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请关闭正在运行的直播估价应用，再点“重试”。" IDRETRY checkRunning
    Goto fail
  installFiles:
    SetOutPath "$INSTDIR"
    ClearErrors
    File /r "${PROGRAM}/*"
    IfErrors copyFail
    WriteUninstaller "$INSTDIR\卸载.exe"
    IfErrors copyFail
    CreateShortcut "$SMPROGRAMS\2CatPrice 直播估价.lnk" "$INSTDIR\2CatPrice.exe"
    CreateShortcut "$DESKTOP\2CatPrice 直播估价.lnk" "$INSTDIR\2CatPrice.exe"
    WriteRegStr HKCU "Software\2CatPrice" "InstallDir" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "DisplayName" "2CatPrice 直播估价"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "DisplayVersion" "${RELEASE_VERSION}"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "UninstallString" '"$INSTDIR\卸载.exe"'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "InstallLocation" "$INSTDIR"
    Goto done
  copyFail:
    MessageBox MB_ICONSTOP "程序文件写入失败，请确认磁盘空间及写入权限后重试。"
  fail:
    SetErrorLevel 1
    Abort
  done:
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  !include "${REMOVE_LIST}"
  Delete "$INSTDIR\卸载.exe"
  RMDir "$INSTDIR"
  ReadRegStr $0 HKCU "Software\2CatPrice" "InstallDir"
  StrCmp $0 "$INSTDIR" 0 finish
  Delete "$SMPROGRAMS\2CatPrice 直播估价.lnk"
  Delete "$DESKTOP\2CatPrice 直播估价.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice"
  DeleteRegKey HKCU "Software\2CatPrice"
  finish:
SectionEnd
