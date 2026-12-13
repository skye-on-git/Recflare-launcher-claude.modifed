Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include StrFunc.nsh
${StrStr}
!define MUI_ICON "launcher.ico"
!define MUI_UNICON "launcher.ico"
!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose the folder where RecFlare Launcher is installed (the folder that contains RecFlare Launcher.exe). Setup only replaces the launcher's app file and keeps a backup."
!define MUI_FINISHPAGE_TITLE "Launcher updated"
!define MUI_FINISHPAGE_TEXT "The launcher now has the RecFlare / Studio toggle, the new tabs and pages, chats, photo upload, UI sounds and the launch screen. Sign out and sign in once so the launcher gets chat access. Open the launcher as usual."
Name "RecFlare Launcher (modified) - Update"
Caption "RecFlare Launcher (modified) - Update"
!ifndef OUTFILE
!define OUTFILE "RecFlare-Launcher-Update.exe"
!endif
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\recroom-studio-launcher"
ShowInstDetails show
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE English

Function .onVerifyInstDir
  IfFileExists "$INSTDIR\resources\app.asar" +2 0
    Abort
FunctionEnd

Function .onInit
  SetShellVarContext current
  ; Find this PC's launcher on its own (the folder depends on the Windows user name):
  ; the registered install folder first, then the usual per-user folders. A folder given
  ; with /D= is left alone.
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\recroom-studio-launcher" 0 done
  StrCpy $INSTDIR ""
  ReadRegStr $0 HKCU "Software\RecRoomStudioSourceLauncher" "InstallLocation"
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\resources\app.asar"
    StrCpy $INSTDIR $0
  ${EndIf}
  ${If} $INSTDIR == ""
  ${AndIf} ${FileExists} "$LOCALAPPDATA\Programs\recroom-studio-launcher\resources\app.asar"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\recroom-studio-launcher"
  ${EndIf}
  ${If} $INSTDIR == ""
  ${AndIf} ${FileExists} "$LOCALAPPDATA\Programs\recflare-launcher\resources\app.asar"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\recflare-launcher"
  ${EndIf}
  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\recroom-studio-launcher"
  ${EndIf}
  done:
FunctionEnd

Section "Update"
  IfFileExists "$INSTDIR\resources\app.asar" +3 0
    MessageBox MB_OK|MB_ICONSTOP "RecFlare Launcher was not found in:$\r$\n$INSTDIR"
    Abort
  ; Warn if this is not launcher 0.2.13 (the version this update was built for).
  FileOpen $0 "$INSTDIR\resources\config.json" r
  ${IfNot} ${Errors}
    FileRead $0 $1 4096
    FileClose $0
    ${StrStr} $2 $1 '"version":"0.2.13"'
    ${If} $2 == ""
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "This update was built for RecFlare Launcher 0.2.13, and the installed launcher reports a different version. Continue anyway?" /SD IDNO IDYES +2
      Abort
    ${EndIf}
  ${EndIf}
  ClearErrors
  StrCpy $3 0
retry_lock:
  ; The launcher keeps app.asar locked while it is open.
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\resources\app.asar", i 0x40000000, i 7, p 0, i 3, i 0x80, p 0)p.r1'
  ${If} $1 == -1
    ${If} ${Silent}
      ; Started by the launcher's own updater: give the launcher up to 20 s to finish closing.
      IntOp $3 $3 + 1
      ${If} $3 < 40
        Sleep 500
        Goto retry_lock
      ${EndIf}
      Abort
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close RecFlare Launcher (and its updater) first, then click Retry." /SD IDCANCEL IDRETRY retry_lock
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r1)'
  DetailPrint "Backing up the current app file..."
  IfFileExists "$INSTDIR\resources\app.asar.before-update" +2 0
    CopyFiles /SILENT "$INSTDIR\resources\app.asar" "$INSTDIR\resources\app.asar.before-update"
  DetailPrint "Installing the new launcher files..."
  SetOutPath "$INSTDIR\resources"
  SetOverwrite on
  ClearErrors
  File "app.asar"
  IfErrors failed
  SetOutPath "$INSTDIR"
  File "build-manifest.json"
  IfErrors failed
  DetailPrint "Done."
  Return
failed:
  MessageBox MB_OK|MB_ICONSTOP "Could not replace the launcher file. The backup app.asar.before-update is in the resources folder."
  Abort
SectionEnd
