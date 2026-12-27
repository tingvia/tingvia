; 覆盖安装、卸载前：先关掉小程序，再等服务端跟着退出、放开 tingvia-server.exe。
; 只认安装目录里的这一个文件，不按进程名去结束别的程序
!macro WAIT_FOR_SERVER
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  StrCpy $R9 0
  ${DoWhile} ${FileExists} "$INSTDIR\tingvia-server.exe"
    ClearErrors
    Delete "$INSTDIR\tingvia-server.exe"
    ${IfThen} $R9 >= 40 ${|} ${ExitDo} ${|}
    IntOp $R9 $R9 + 1
    ${If} ${FileExists} "$INSTDIR\tingvia-server.exe"
      Sleep 250
    ${EndIf}
  ${Loop}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro WAIT_FOR_SERVER
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro WAIT_FOR_SERVER
!macroend

; 升级时默认直接覆盖，不先卸载：旧版的卸载程序会顺手删掉「开机自动启动」和桌面快捷方式（0.13.0 已经发出去了，改不了它）。
; 还是选了先卸载的，装完把这两样放回去。静默安装不经过界面，也不会先卸载，用不着
!define AUTOSTART_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define MUI_CUSTOMFUNCTION_GUIINIT RememberBeforeUpgrade
Var KeptAutostart
Var KeptDesktopShortcut

; 放在这个钩子里而不是文件开头：要用到的变量（ReinstallPageCheck 等）到这里才声明过
!macro NSIS_HOOK_PREFINISHPAGE
  Function RememberBeforeUpgrade
    ReadRegStr $KeptAutostart HKCU "${AUTOSTART_KEY}" "${PRODUCTNAME}"
    StrCpy $KeptDesktopShortcut 0
    ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      StrCpy $KeptDesktopShortcut 1
    ${EndIf}
    ; 「已安装」页的第二项：版本不同时是「直接安装」；版本相同时是「卸载」，不能预选
    ReadRegStr $ExistingVersion HKCU "${UNINSTKEY}" "DisplayVersion"
    ${If} $ExistingVersion != ""
    ${AndIf} $ExistingVersion != "${VERSION}"
      StrCpy $ReinstallPageCheck 2
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $KeptAutostart != ""
    WriteRegStr HKCU "${AUTOSTART_KEY}" "${PRODUCTNAME}" $KeptAutostart
  ${EndIf}
  ${If} $KeptDesktopShortcut = 1
  ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}
!macroend
