; Extra uninstall step: offer to delete Phantom's game files too. Worlds are always kept.
!include "${BUILD_RESOURCES_DIR}\phantom-data.nsh"

!macro customUnInstall
  ; Updates run the uninstaller silently; never ask or delete anything then.
  IfSilent phantom_keep_data
  IfFileExists "$APPDATA\.phantom\*.*" 0 phantom_keep_data
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete Phantom's game files?$\r$\n$\r$\nThis removes Java, the Minecraft files, your setups with their mods, settings and screenshots, and your Phantom sign-in (about 1 GB or more).$\r$\n$\r$\nYour worlds are kept in $APPDATA\.phantom\saves." /SD IDNO IDNO phantom_keep_data
    !insertmacro PhantomDeleteGameData "$APPDATA\.phantom"
    RMDir /r "$APPDATA\phantom-launcher"
  phantom_keep_data:
!macroend
