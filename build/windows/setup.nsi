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
!include "${__FILEDIR__}/installer-files.nsh"
SetOverwrite on
ShowInstDetails show
VIProductVersion "${RELEASE_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "2CatPrice 直播估价"
VIAddVersionKey /LANG=2052 "FileDescription" "2CatPrice 个人安装包"
VIAddVersionKey /LANG=2052 "FileVersion" "${RELEASE_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "2CatPrice"
!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装 2CatPrice 直播估价"
!ifdef GPU_ONLINE
  !define MUI_WELCOMEPAGE_TEXT "安装时自动下载语音模型（1.58 GB）和 NVIDIA 显卡加速组件（564 MB）。已有文件校验通过后直接复用。请预留至少 6 GB 可用空间。"
!else
  !define MUI_WELCOMEPAGE_TEXT "请先解压整个文件夹。安装程序会优先使用同目录 models 文件夹里的语音模型，缺少文件时才联网下载。请预留至少 6 GB 可用空间。"
!endif
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择当前账号可写的安装目录。车型、学习模型、语音和设置均保存在安装位置下。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\2CatPrice.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开直播估价"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_TEXT "语音模型已校验并加载。首次安装已带入声源、话术、车型和账号列表。新电脑需要重新验证账号登录，豆包需在本机登录。"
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
  !ifdef GPU_ONLINE
    ; Runtime DLLs plus temporary NVIDIA download.
    AddSize 1321000
  !endif
  !ifdef COMPACT_SEED
    ; Allow for both the packed seed and a complete, validated staging copy.
    AddSize ${SEED_KIB}
  !endif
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
    DetailPrint "正在校验语音模型，缺少时自动下载（约 1.58 GB）……"
    nsExec::ExecToLog '"$PLUGINSDIR\model-fetch.exe" "$INSTDIR\data\qwen3-tts" "$EXEDIR\models"'
    Pop $0
    StrCmp $0 "0" load
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "语音模型安装失败。请检查网络和磁盘空间，点“重试”继续下载。" IDRETRY download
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
    !ifdef GPU_ONLINE
      !insertmacro PrepareCUDA "$INSTDIR\resources\voice-win\cuda"
      StrCmp $0 "0" gpuReady
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "NVIDIA 显卡加速组件安装失败。请检查网络和磁盘空间，点“重试”继续下载。" IDRETRY checkRunning
      Goto fail
      gpuReady:
    !endif
    SetOutPath "$INSTDIR"
    ClearErrors
    !insertmacro CopyProgram
    IfErrors copyFail
    !ifdef COMPACT_SEED
      ; Use the existing private Python runtime, not a system installation.
      SetOutPath "$PLUGINSDIR"
      File /oname=restore-seed.py "${__FILEDIR__}/restore-seed.py"
      SetCompress off
      File /oname=seed.zip "${COMPACT_SEED}"
      SetCompress auto
      IfErrors copyFail
      restoreSeed:
        DetailPrint "正在无损还原录音和车型图片，逐条校验录音……"
        nsExec::ExecToLog '"$INSTDIR\resources\voice-win\prosody\python.exe" -I -B "$PLUGINSDIR\restore-seed.py" "$PLUGINSDIR\seed.zip" "$INSTDIR\resources\defaults\catalog-seed.sqlite" "${SEED_SHA256}"'
        Pop $0
        StrCmp $0 "0" seedDone
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "录音或车型资料还原失败。请确认安装包完整、磁盘有足够空间后重试。原有用户数据库未改动。" IDRETRY restoreSeed
        Goto fail
      seedDone:
        DetailPrint "录音和车型资料已还原，录音校验通过。"
        Delete "$PLUGINSDIR\seed.zip"
        ClearErrors
    !endif
    ; Never replace a previous installation's settings or reference voice.
    IfFileExists "$INSTDIR\data\valuation.sqlite" personalDone
    SetOverwrite off
    SetOutPath "$INSTDIR\data"
    File "${PERSONAL}/reply-knowledge.json"
    File "${PERSONAL}/doubao-app-settings.json"
    SetOutPath "$INSTDIR\data\voice-library"
    File "${PERSONAL}/female-source.sqlite"
    SetOverwrite on
    IfErrors copyFail
  personalDone:
    SetOutPath "$INSTDIR"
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
