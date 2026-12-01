Unicode true
RequestExecutionLevel user
!include LogicLib.nsh
!include "${MOVES}"
Name "2CatPrice 程序更新"
OutFile "${SETUP}"
Icon "${ICON}"
SetCompressor zlib
ShowInstDetails show
AutoCloseWindow true
Page instfiles
Var Work
Var Touched
Function .onInit
  ReadEnvStr $INSTDIR TWOCAT_UPDATE_DIR
  ReadEnvStr $1 TWOCAT_UPDATE_PID
  StrCmp $INSTDIR "" bad
  StrCmp $1 "" bad
  IfFileExists "$INSTDIR\2CatPrice.exe" 0 bad
  IfFileExists "$INSTDIR\resources\defaults\catalog-seed.sqlite" 0 bad
  ; The updater is launched before Electron quits. Don't replace any loaded files.
  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i r1)p.r0'
  IntPtrCmp $0 0 ready
  System::Call 'kernel32::WaitForSingleObject(p r0,i 60000)i.r1'
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCmp $1 0 ready
  MessageBox MB_ICONSTOP "原应用还未退出，更新未执行。"
  Abort
  bad:
    MessageBox MB_ICONSTOP "请在已安装的 2CatPrice 中点击更新；首次安装请使用完整安装包。"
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
  File /r "${PROGRAM}/*"
  IfErrors failed
  SetOutPath "$TEMP"
  !insertmacro ApplyChanges
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "DisplayVersion" "${VERSION}"
  RMDir /r "$Work"
  SetOutPath "$INSTDIR"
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
