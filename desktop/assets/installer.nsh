; OpenFish additions to the Windows installer (electron-builder includes this file, see "nsis.include" in package.json).
; Uninstalling removes the program only. Her chats, memories and settings live in %USERPROFILE%\.openfish (and her
; browser logins in %APPDATA%\OpenFish); both stay, so installing again picks up where she was.
; Saved as UTF-8 with BOM so NSIS reads the Chinese text right.

!macro customUnInit
  ; Only when a person started the uninstaller (Settings > Apps, or the Start menu), not for an update or a silent /S run.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${If} ${Errors}
    ${If} $LANGUAGE == 2052
    ${OrIf} $LANGUAGE == 1028
    ${OrIf} $LANGUAGE == 3076
      MessageBox MB_OK|MB_ICONINFORMATION "这里只删除 OpenFish 程序。$\r$\n$\r$\n她的聊天、记忆和设置都还留在：$\r$\n$PROFILE\.openfish$\r$\n$\r$\n以后重新安装 OpenFish，她还在。$\r$\n要彻底删掉她，卸载完以后把这个文件夹删掉就行。"
    ${Else}
      MessageBox MB_OK|MB_ICONINFORMATION "This removes the OpenFish program only.$\r$\n$\r$\nHer chats, memories and settings stay in:$\r$\n$PROFILE\.openfish$\r$\n$\r$\nInstall OpenFish again and she is still there.$\r$\nTo remove her for good, delete that folder after uninstalling."
    ${EndIf}
  ${EndIf}
!macroend
