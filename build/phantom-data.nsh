; Deletes Phantom's game files under ROOT (normally %APPDATA%\.phantom) but never the worlds.
; Each setup folder reaches the shared worlds folder (ROOT\saves) through a link named "saves".
; That link is removed first (RMDir without /r only removes the link itself), and a setup whose
; "saves" is still there afterwards is a real folder with worlds in it, so that setup is kept.
!macro PhantomDeleteGameData ROOT
  FindFirst $R0 $R1 "${ROOT}\instances\*.*"
  phantom_setup_loop:
    StrCmp $R1 "" phantom_setup_done
    StrCmp $R1 "." phantom_setup_next
    StrCmp $R1 ".." phantom_setup_next
    RMDir "${ROOT}\instances\$R1\saves"
    IfFileExists "${ROOT}\instances\$R1\saves\*.*" phantom_setup_next
    RMDir /r "${ROOT}\instances\$R1"
  phantom_setup_next:
    FindNext $R0 $R1
    Goto phantom_setup_loop
  phantom_setup_done:
  FindClose $R0
  RMDir "${ROOT}\instances"
  RMDir /r "${ROOT}\runtime"
  RMDir /r "${ROOT}\versions"
  RMDir /r "${ROOT}\libraries"
  RMDir /r "${ROOT}\assets"
  RMDir /r "${ROOT}\cache"
  Delete "${ROOT}\setups.json"
!macroend
