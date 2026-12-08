!macro customInstall
  SetOutPath "$PLUGINSDIR"
  File /oname=install-listening-prerequisite.ps1 "${BUILD_RESOURCES_DIR}\install-listening-prerequisite.ps1"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-listening-prerequisite.ps1" "$INSTDIR\resources\listening\python\python.exe"'
  Pop $0
  ${If} $0 != "0"
    DetailPrint "Microsoft Visual C++ Runtime setup failed ($0)."
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "Listening transcription requires the Microsoft Visual C++ x64 Redistributable. Install it from Microsoft and reopen OCS Desktop Community."
  ${EndIf}
  SetOutPath "$INSTDIR"
!macroend
