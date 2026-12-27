; Linked folders need the app's own files, so an uninstall undoes them first:
; the Path entry, the launcher and each account's own Claude folder.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\cc-logins.exe" --unlink-all'
  ${EndIf}
!macroend
