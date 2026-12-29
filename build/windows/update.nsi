Unicode true
RequestExecutionLevel user
!include LogicLib.nsh
!include "${MOVES}"
Name "2CatPrice 程序更新"
OutFile "${SETUP}"
Icon "${ICON}"
!define UPDATE_PAYLOAD
!include "${__FILEDIR__}/installer-files.nsh"
ShowInstDetails show
AutoCloseWindow true
Page instfiles
Var Work
Var Touched
Var Manual
Function .onInit
  ReadEnvStr $INSTDIR TWOCAT_UPDATE_DIR
  ReadEnvStr $1 TWOCAT_UPDATE_PID
  ; A manually opened Update can target only this user's registered installation.
  ; Never mix an incomplete app launch environment with the registry fallback.
  StrCmp $INSTDIR "" manual
  StrCmp $1 "" bad
  Goto validate
  manual:
    StrCmp $1 "" 0 bad
    StrCpy $Manual 1
    ClearErrors
    ReadRegStr $INSTDIR HKCU "Software\2CatPrice" "InstallDir"
    IfErrors bad
    StrCmp $INSTDIR "" bad
  validate:
  IfFileExists "$INSTDIR\2CatPrice.exe" 0 bad
  IfFileExists "$INSTDIR\resources\app.asar" 0 bad
  IfFileExists "$INSTDIR\resources\defaults\catalog-seed.sqlite" 0 bad
  StrCmp $1 "" checkClosed
  ; The updater is launched before Electron quits. Don't replace any loaded files.
  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i r1)p.r0'
  IntPtrCmp $0 0 checkClosed
  System::Call 'kernel32::WaitForSingleObject(p r0,i 60000)i.r1'
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCmp $1 0 checkClosed
  MessageBox MB_ICONSTOP "原应用还未退出，更新未执行。"
  Abort
  checkClosed:
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\2CatPrice.exe", i 0x40000000, i 0, p 0, i 3, i 128, p 0)p.r0'
    IntPtrCmp $0 -1 inUse
    System::Call 'kernel32::CloseHandle(p r0)'
    Goto ready
  inUse:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "2CatPrice 仍在运行或文件被占用。请先退出应用（Alt + F4），再点“重试”。" IDRETRY checkClosed
    Abort
  bad:
    MessageBox MB_ICONSTOP "未找到完整的 2CatPrice 安装。请用原来的 Windows 账号运行更新包；首次安装请使用完整安装包。"
    Abort
  ready:
FunctionEnd
Section
  StrCpy $Touched 0
  ClearErrors
  GetTempFileName $Work "$INSTDIR"
  IfErrors noSpace
  Delete "$Work"
  CreateDirectory "$Work\old"
  IfErrors noSpace
  SetOutPath "$Work\new"
  ClearErrors
  !insertmacro CopyProgram
  IfErrors failed
  !ifdef GPU_ONLINE
    ; Prepare the new tree before the first move. Never modify the running tree.
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=model-fetch.exe "${FETCHER}"
    IfErrors failed
    prepareGPU:
    !insertmacro PrepareCUDA "$Work\new\resources\voice-win\cuda"
    StrCmp $0 "0" gpuReady
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "NVIDIA 显卡加速组件安装失败。点“重试”继续下载，或取消并保留原版本。" IDRETRY prepareGPU
    SetOutPath "$TEMP"
    RMDir /r "$Work"
    SetErrorLevel 1
    Abort
    gpuReady:
  !endif
  SetOutPath "$TEMP"
  !insertmacro ApplyChanges
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "DisplayVersion" "${VERSION}"
  RMDir /r "$Work"
  SetOutPath "$INSTDIR"
  ; In-app updates already live here. A manually launched public Update
  ; keeps a best-effort base too. Never overwrite a file or cache a Setup.
  ${If} $Manual == 1
    CreateDirectory "$INSTDIR\data\updates"
    System::Call 'kernel32::CopyFileW(w "$EXEPATH", w "$INSTDIR\data\updates\2CatPrice-Update-${VERSION}-win-x64.exe", i 1)i.r0'
  ${EndIf}
  ClearErrors
  Exec '"$INSTDIR\2CatPrice.exe"'
  IfErrors relaunchFailed
  Goto done
  rollback:
    !insertmacro UndoChanges
  failed:
    SetOutPath "$TEMP"
    RMDir /r "$Work"
  noSpace:
    MessageBox MB_ICONSTOP "更新未安装，原版本已保留。请检查磁盘空间或是否还有其他应用实例在运行。"
    SetErrorLevel 1
    Abort
  rollbackFailed:
    MessageBox MB_ICONSTOP "还原文件未完成。备份已保留在 $Work，请保留该目录并用完整安装包修复。"
    SetErrorLevel 2
    Abort
  relaunchFailed:
    MessageBox MB_ICONINFORMATION "更新已安装，请从原快捷方式启动应用。"
  done:
SectionEnd
