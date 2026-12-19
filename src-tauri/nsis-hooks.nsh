!macro NSIS_HOOK_PREINSTALL
  ; Give an auto-updating Watchflow instance a moment to exit, then ensure it is terminated before Tauri's KillProc check
  Sleep 500
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
  Sleep 300

  ; Clean up any unlocked .old copies from previous updates
  Delete "$INSTDIR\watchflow_thumb.dll.old*"

  ; If watchflow_thumb.dll is locked by Windows Explorer, rename it so the new DLL can be written
  IfFileExists "$INSTDIR\watchflow_thumb.dll" 0 _watchflow_thumb_done
    ClearErrors
    Delete "$INSTDIR\watchflow_thumb.dll"
    IfFileExists "$INSTDIR\watchflow_thumb.dll" 0 _watchflow_thumb_done
      StrCpy $0 0
      _watchflow_thumb_loop:
        IfFileExists "$INSTDIR\watchflow_thumb.dll.old$0" 0 _watchflow_thumb_rename
        IntOp $0 $0 + 1
        IntCmp $0 20 _watchflow_thumb_done _watchflow_thumb_loop _watchflow_thumb_done
      _watchflow_thumb_rename:
        Rename "$INSTDIR\watchflow_thumb.dll" "$INSTDIR\watchflow_thumb.dll.old$0"
        Delete /REBOOTOK "$INSTDIR\watchflow_thumb.dll.old$0"
  _watchflow_thumb_done:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Register Watchflow as an available magnet: URL handler without overwriting an existing default
  ReadRegStr $0 HKCU "Software\Classes\magnet\shell\open\command" ""
  StrCmp $0 "" 0 _watchflow_magnet_done
    WriteRegStr HKCU "Software\Classes\magnet" "" "URL:Magnet Protocol"
    WriteRegStr HKCU "Software\Classes\magnet" "URL Protocol" ""
    WriteRegStr HKCU "Software\Classes\magnet\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
    WriteRegStr HKCU "Software\Classes\magnet\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  _watchflow_magnet_done:

  ; Also register under RegisteredApplications / Capabilities so users can pick Watchflow in Windows Default Apps
  WriteRegStr HKCU "Software\Watchflow\Capabilities" "ApplicationName" "Watchflow"
  WriteRegStr HKCU "Software\Watchflow\Capabilities" "ApplicationDescription" "Local Media Explorer and Torrent Downloader"
  WriteRegStr HKCU "Software\Watchflow\Capabilities\URLAssociations" "magnet" "Watchflow.Magnet"
  WriteRegStr HKCU "Software\Classes\Watchflow.Magnet" "" "URL:Magnet Protocol"
  WriteRegStr HKCU "Software\Classes\Watchflow.Magnet" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\Watchflow.Magnet\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\Watchflow.Magnet\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "Software\RegisteredApplications" "Watchflow" "Software\Watchflow\Capabilities"
!macroend
