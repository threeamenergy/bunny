; Uninstalling also removes the "Start with Windows" shortcut Bunny may have made (updates keep it).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$SMSTARTUP\Bunny.lnk"
  ${endIf}
!macroend
