; OpenFish additions to the Windows installer (electron-builder includes this file, see "nsis.include" in package.json).
; The installer is the assisted kind (oneClick false) with one page to pick the folder: per user, no admin rights.
; Pages: folder -> installing -> finish ("run OpenFish"). The "for me / for everyone" page is never shown (customInstallMode).
; Upgrading from the old one-click installer (0.2.x, 0.3.0): electron-builder reads the old folder from
; HKCU\Software\<APP_GUID>\InstallLocation (same appId, so the same GUID) and offers it on the folder page; the install
; section runs the old uninstaller silently (keeps the data) and writes into that folder, the same shortcut names and
; the same uninstall entry, so no second copy is left. The old folder (...\openfish-desktop) contains "OpenFish" in any
; case, so instFilesPre does not add another "\OpenFish" under it.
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

; Never ask "for me or for everyone": always for this user, without admin rights.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
  ; the folder page: where it goes, that her data is elsewhere, and why "Install" can be grey
  !define MUI_DIRECTORYPAGE_TEXT_TOP "$(ofDirTop)"

  !macro customHeader
    LangString ofDirTop 2052 "OpenFish 会装在下面这个文件夹。不想改的话直接点「安装」就行。$\r$\n她的聊天、记忆和设置不在这里，一直在 $PROFILE\.openfish，换文件夹、重装都不会丢。$\r$\n需要管理员权限的文件夹（比如 Program Files）装不了，选了那里「安装」会变灰。"
    LangString ofDirTop 1033 "OpenFish will be installed in the folder below. If you don't mind where, just click Install.$\r$\nHer chats, memories and settings are not kept here but in $PROFILE\.openfish: changing the folder or reinstalling never loses them.$\r$\nFolders that need administrator rights (such as Program Files) can't be used: Install stays grey there."
  !macroend

  ; Called by the folder page whenever the path changes; Abort greys out "Install". OpenFish installs without admin
  ; rights, so a folder this user can't write to (Program Files, Windows, a drive that isn't there) is refused here
  ; instead of failing halfway. The check makes and removes an empty test folder in the nearest folder that exists.
  Function .onVerifyInstDir
    Push $R0
    Push $R1
    StrCpy $R0 $INSTDIR
    find:
      IfFileExists "$R0\*.*" found
      ${GetParent} $R0 $R1
      StrCmp $R1 "" refuse
      StrCmp $R1 $R0 refuse
      StrCpy $R0 $R1
      Goto find
    found:
      RMDir "$R0\.openfish-write-test"
      ClearErrors
      CreateDirectory "$R0\.openfish-write-test"
      IfErrors refuse
      IfFileExists "$R0\.openfish-write-test\*.*" 0 refuse
      RMDir "$R0\.openfish-write-test"
      Pop $R1
      Pop $R0
      Return
    refuse:
      Pop $R1
      Pop $R0
      Abort
  FunctionEnd
!endif
