!include "LogicLib.nsh"
!include "x64.nsh"
!include "StdUtils.nsh"
!define APP_EXECUTABLE_FILENAME "${PRODUCT_FILENAME}.exe"

# Match the upstream portable loader. The 7z extractor checks the payload.
CRCCheck off
RequestExecutionLevel user
XPStyle on
AutoCloseWindow true
ShowInstDetails nevershow
SilentInstall normal
Name "Folio"
Caption "正在准备 Folio…"
Icon "${MUI_ICON}"
Page instfiles "" ShowPreparationProgress

Var RuntimeRoot
Var RuntimePath
Var Pending
Var CacheReady
Var RuntimeLock
Var LauncherStarted
Var PreparationPageMs

Function .onInit
  System::Call 'kernel32::GetTickCount() i.r0'
  StrCpy $LauncherStarted $0
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Folio 需要 Windows 11 x64。"
    Quit
  ${EndIf}
  StrCpy $RuntimeRoot "$EXEDIR\Folio-runtime"
  StrCpy $RuntimePath "$RuntimeRoot\${FOLIO_BUILD_ID}"

  Call CheckCache
  ${If} $CacheReady == 1
    SetSilent silent
  ${EndIf}
FunctionEnd

Function ShowPreparationProgress
  System::Call 'kernel32::GetTickCount() i.r0'
  IntOp $PreparationPageMs $0 - $LauncherStarted
FunctionEnd

Function CheckCache
  StrCpy $CacheReady 0
  IfFileExists "$RuntimePath\.ready" 0 done
  IfFileExists "$RuntimePath\${APP_EXECUTABLE_FILENAME}" 0 done
  IfFileExists "$RuntimePath\resources\app.asar" 0 done
  IfFileExists "$RuntimePath\icudtl.dat" 0 done
  IfFileExists "$RuntimePath\resources.pak" 0 done
  StrCpy $CacheReady 1
  done:
FunctionEnd

Section
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Folio.Runtime.${FOLIO_BUILD_ID}") p.r0'
  StrCpy $RuntimeLock $0
  ${If} $RuntimeLock == 0
    Goto lockFailed
  ${EndIf}
  System::Call 'kernel32::WaitForSingleObject(p $RuntimeLock, i 300000) i.r0'
  ${If} $0 != 0
  ${AndIf} $0 != 128
    Goto lockFailed
  ${EndIf}

  Call CheckCache
  ${If} $CacheReady != 1
    SetDetailsPrint textonly
    DetailPrint "正在准备 Folio… 0%"
    ClearErrors
    CreateDirectory "$RuntimeRoot"
    IfErrors prepareFailed
    GetTempFileName $Pending "$RuntimeRoot"
    IfErrors prepareFailed
    Delete "$Pending"
    SetOutPath "$Pending"
    IfErrors prepareFailed
    InitPluginsDir
    SetCompress off
    File /oname=$PLUGINSDIR\app-64.7z "${APP_64}"
    SetCompress auto
    ClearErrors
    Nsis7z::ExtractWithDetails "$PLUGINSDIR\app-64.7z" "正在解压 Folio… %s"
    IfErrors prepareFailed
    IfFileExists "$Pending\${APP_EXECUTABLE_FILENAME}" 0 prepareFailed
    IfFileExists "$Pending\resources\app.asar" 0 prepareFailed
    IfFileExists "$Pending\icudtl.dat" 0 prepareFailed
    IfFileExists "$Pending\resources.pak" 0 prepareFailed
    FileOpen $0 "$Pending\.ready" w
    IfErrors prepareFailed
    FileWrite $0 "${FOLIO_BUILD_ID}"
    FileClose $0
    IfErrors prepareFailed
    SetOutPath "$EXEDIR"
    IfFileExists "$RuntimePath\*.*" 0 publish
    GetTempFileName $1 "$RuntimeRoot"
    IfErrors prepareFailed
    Delete "$1"
    Rename "$RuntimePath" "$1"
    IfErrors prepareFailed

    publish:
    ClearErrors
    Rename "$Pending" "$RuntimePath"
    IfErrors prepareFailed
    StrCpy $Pending ""
    DetailPrint "准备完成 100%"
  ${EndIf}

  SetOutPath "$EXEDIR"
  System::Call 'kernel32::SetEnvironmentVariableW(w "PORTABLE_EXECUTABLE_DIR", w "$EXEDIR")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "PORTABLE_EXECUTABLE_FILE", w "$EXEPATH")'
  System::Call 'kernel32::GetTickCount() i.r0'
  IntOp $0 $0 - $LauncherStarted
  System::Call 'kernel32::SetEnvironmentVariableW(w "FOLIO_LAUNCHER_MS", w "$0")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "FOLIO_CACHE_HIT", w "$CacheReady")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "FOLIO_PREPARATION_PAGE_MS", w "$PreparationPageMs")'
  ${StdUtils.GetAllParameters} $R0 0
  ClearErrors
  Exec '"$RuntimePath\${APP_EXECUTABLE_FILENAME}" $R0'
  IfErrors launchFailed
  System::Call 'kernel32::ReleaseMutex(p $RuntimeLock)'
  System::Call 'kernel32::CloseHandle(p $RuntimeLock)'
  Goto finished

  lockFailed:
  MessageBox MB_OK|MB_ICONSTOP "Folio 无法准备运行缓存，请稍后重试。"
  SetErrorLevel 1
  Quit

  prepareFailed:
  SetOutPath "$EXEDIR"
  ${If} $Pending != ""
    RMDir /r "$Pending"
  ${EndIf}
  MessageBox MB_OK|MB_ICONSTOP "无法在以下位置准备 Folio 运行缓存：$\r$\n$RuntimeRoot$\r$\n请把 Folio 放到可写目录，检查剩余空间后重试。"
  SetErrorLevel 1
  Quit

  launchFailed:
  MessageBox MB_OK|MB_ICONSTOP "Folio 无法启动。请关闭 Folio，删除同级的 Folio-runtime 文件夹后重试。"
  SetErrorLevel 1
  Quit

  finished:
SectionEnd
