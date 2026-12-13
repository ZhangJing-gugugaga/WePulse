!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode != 1
    Push $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "WePulse.Desktop"
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" --autostart'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "WePulse.Desktop"
    ${EndIf}
    Pop $0
  ${EndIf}
!macroend
