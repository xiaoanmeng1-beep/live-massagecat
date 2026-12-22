Unicode true
RequestExecutionLevel user
Name "2CatPrice ${VERSION} 程序更新"
OutFile "${SETUP}"
Icon "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "2CatPrice"
VIAddVersionKey "FileDescription" "2CatPrice Windows x64 程序更新"
VIAddVersionKey "FileVersion" "${VERSION}.0"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "2CatPrice"
SetCompressor zlib
ShowInstDetails show
AutoCloseWindow true
DirText "请先完全退出 2CatPrice，选择 0.2.12、0.2.13、1.1.2、1.1.3 或 1.1.4 的原安装目录。只更新程序代码，保留原有数据和语音引擎。"
PageEx directory
  PageCallbacks manualOnly
PageExEnd
Page instfiles
Var Manual
Var TempFile

Function manualOnly
  StrCmp $Manual 1 +2
  Abort
FunctionEnd

Function .onInit
  ReadEnvStr $INSTDIR TWOCAT_UPDATE_DIR
  ReadEnvStr $1 TWOCAT_UPDATE_PID
  StrCmp $INSTDIR "" manual
  StrCmp $1 "" bad
  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i r1)p.r0'
  IntPtrCmp $0 0 done
  System::Call 'kernel32::WaitForSingleObject(p r0,i 60000)i.r1'
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCmp $1 0 done bad
manual:
  IfSilent bad
  StrCpy $Manual 1
  ReadRegStr $INSTDIR HKCU "Software\2CatPrice" "InstallDir"
  StrCmp $INSTDIR "" 0 done
  ReadRegStr $INSTDIR HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "InstallLocation"
  StrCmp $INSTDIR "" 0 done
  IfFileExists "$EXEDIR\2CatPrice.exe" 0 fallback
  StrCpy $INSTDIR "$EXEDIR"
  Goto done
fallback:
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\2CatPrice"
  Goto done
bad:
  MessageBox MB_ICONSTOP "请退出 2CatPrice 后双击更新包，选择原安装目录。" /SD IDOK
  SetErrorLevel 1
  Abort
done:
FunctionEnd

Section
  IfFileExists "$INSTDIR\resources\app.asar" 0 incompatible
  IfFileExists "$INSTDIR\resources\defaults\catalog-seed.sqlite" 0 incompatible
  IfFileExists "$INSTDIR\resources\voice-win\prosody\prosody-worker.py" 0 incompatible
  IfFileExists "$INSTDIR\resources\app.asar.unpacked\douyin-viewer-identity.mjs" 0 incompatible
  IfFileExists "$INSTDIR\resources\app.asar.unpacked\app\douyin-im\win32-x64\notifier.exe" 0 incompatible
  ClearErrors
  GetDLLVersion "$INSTDIR\2CatPrice.exe" $0 $1
  IfErrors incompatible
  ; PE file version 0.2.12.0. The Electron host stays unchanged.
  StrCmp $0 2 0 incompatible
  StrCmp $1 786432 0 incompatible
  ; A mapped executable cannot be opened for exclusive write.
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\2CatPrice.exe", i 0xc0000000, i 0, p 0, i 3, i 128, p 0)p.r0'
  IntPtrCmp $0 -1 busy
  System::Call 'kernel32::CloseHandle(p r0)'
  ClearErrors
  GetTempFileName $TempFile "$INSTDIR\resources"
  IfErrors failed
  SetOverwrite on
  File "/oname=$TempFile" "${ASAR}"
  IfErrors cleanup
  ; Replace in one rename on the same volume. Never delete the previous archive first.
  System::Call 'kernel32::MoveFileExW(w "$TempFile", w "$INSTDIR\resources\app.asar", i 9)i.r0'
  StrCmp $0 0 cleanup
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "InstallLocation"
  StrCmp $0 $INSTDIR 0 +2
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\2CatPrice" "DisplayVersion" "${VERSION}"
  IfSilent done
  StrCmp $Manual 1 manualDone
  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\2CatPrice.exe"'
  Goto done
manualDone:
  MessageBox MB_ICONINFORMATION "已更新至 ${VERSION}，请从原快捷方式启动 2CatPrice。"
  Goto done
incompatible:
  MessageBox MB_ICONSTOP "请选择已安装 2CatPrice 0.2.12、0.2.13、1.1.2、1.1.3 或 1.1.4 的目录。更早版本请先升级到 0.2.12。" /SD IDOK
  SetErrorLevel 2
  Abort
busy:
  MessageBox MB_ICONSTOP "程序仍在运行或没有写入权限。请完全退出后重试。" /SD IDOK
  SetErrorLevel 3
  Abort
cleanup:
  Delete "$TempFile"
failed:
  MessageBox MB_ICONSTOP "更新未完成，原有程序保留。请检查磁盘空间及文件权限。" /SD IDOK
  SetErrorLevel 4
  Abort
done:
SectionEnd
