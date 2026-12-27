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
