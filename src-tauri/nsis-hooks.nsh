!macro NSIS_HOOK_PREINSTALL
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
