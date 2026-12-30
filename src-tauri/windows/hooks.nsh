!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove default notes data directory ($INSTDIR\data) ONLY when the user
  ; explicitly checked "Delete app data" during a real uninstall (never during updates).
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    RMDir /r /REBOOTOK "$INSTDIR\data"
    RMDir /REBOOTOK "$INSTDIR"
  ${EndIf}
!macroend
