; OpenFish additions to the Windows installer (electron-builder includes this file, see "nsis.include" in package.json).
; The installer is the assisted kind (oneClick false) with one page to pick the folder: per user, no admin rights.
; Pages: folder -> installing -> finish ("run OpenFish"). The "for me / for everyone" page is never shown (customInstallMode).
; Upgrading from the old one-click installer (0.2.x, 0.3.0): electron-builder reads the old folder from
; HKCU\Software\<APP_GUID>\InstallLocation (same appId, so the same GUID) and offers it on the folder page; the install
; section runs the old uninstaller silently (keeps the data) and writes into that folder, the same shortcut names and
; the same uninstall entry, so no second copy is left. The old folder (...\openfish-desktop) contains "OpenFish" in any
; case, so instFilesPre does not add another "\OpenFish" under it.
; Uninstalling removes the program only. Her chats, memories and settings live by default in %USERPROFILE%\.openfish
; (or the custom OPENFISH_HOME / pointer directory, which also co-locates shell-data); they stay, so installing again picks up where she was.
; Saved as UTF-8 with BOM so NSIS reads the Chinese / Japanese text right.

; Crisp text in the wizard (all languages, installer and uninstaller). NSIS's own language files pick 宋体 (SimSun),
; 新細明體 and ＭＳ Ｐゴシック at 9pt, which have blocky hinted/bitmap glyphs on today's Windows; and an installer without
; a DPI-aware manifest is bitmap-stretched by Windows at 125%/150% scaling (发虚). Use the modern ClearType UI fonts
; instead and declare the installer DPI-aware so it is drawn at native pixels on HiDPI displays.
; (Windows 10+ has all four fonts; Electron 45 does not run on older Windows anyway.)
; ManifestDPIAware and SetFont are compile-time installer attributes: keep them here, before electron-builder
; includes MUI2 and the language files.
ManifestDPIAware true
SetFont /LANG=2052 "Microsoft YaHei UI" 9   ; zh_CN
SetFont /LANG=1028 "Microsoft JhengHei UI" 9 ; zh_TW
SetFont /LANG=1033 "Segoe UI" 9             ; en_US
SetFont /LANG=1041 "Yu Gothic UI" 9          ; ja_JP

!macro customUnInit
  ; Only when a person started the uninstaller (Settings > Apps, or the Start menu), not for an update or a silent /S run.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${If} ${Errors}
    ${If} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONINFORMATION "这里只删除 OpenFish 程序。$\r$\n$\r$\n她的聊天、记忆和设置都还留着（默认在 $PROFILE\.openfish；若修改过数据目录，可在菜单「帮助 → 打开数据文件夹」中查看实际位置）。$\r$\n$\r$\n以后重新安装 OpenFish，她还在。$\r$\n要彻底删掉她，卸载完以后把对应的数据文件夹删掉就行。"
    ${ElseIf} $LANGUAGE == 1028
    ${OrIf} $LANGUAGE == 3076
      MessageBox MB_OK|MB_ICONINFORMATION "這裡只刪除 OpenFish 程式。$\r$\n$\r$\n她的聊天、記憶和設定都還留著（預設在 $PROFILE\.openfish；若修改過資料目錄，可在選單「說明 → 打開存資料的資料夾」中查看實際位置）。$\r$\n$\r$\n以後重新安裝 OpenFish，她還在。$\r$\n要徹底刪掉她，解除安裝完之後把對應的資料夾刪掉就行。"
    ${ElseIf} $LANGUAGE == 1041
      MessageBox MB_OK|MB_ICONINFORMATION "ここでは OpenFish のプログラム本体のみを削除します。$\r$\n$\r$\nチャット・記憶・設定は残ります（既定の場所は $PROFILE\.openfish です。データフォルダを変更している場合は、メニューの「ヘルプ → データフォルダを開く」から実際の場所を確認できます）。$\r$\n$\r$\n後で OpenFish を再インストールしても、彼女はそのまま残っています。$\r$\n完全に削除したい場合は、アンインストール後にそのデータフォルダを削除してください。"
    ${Else}
      MessageBox MB_OK|MB_ICONINFORMATION "This removes the OpenFish program only.$\r$\n$\r$\nHer chats, memories and settings stay (by default in $PROFILE\.openfish; if you changed the data folder, check Help → Open Data Folder in the menu).$\r$\n$\r$\nInstall OpenFish again and she is still there.$\r$\nTo remove her for good, delete that data folder after uninstalling."
    ${EndIf}
  ${EndIf}
!macroend

; Never ask "for me or for everyone": always for this user, without admin rights.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; OpenFish does not use electron-updater: clean up the cached duplicate installer (~125 MB) if created.
!macro customInstall
  Delete "$LOCALAPPDATA\openfish-desktop-updater\installer.exe"
  RMDir "$LOCALAPPDATA\openfish-desktop-updater"
!macroend

!macro customUnInstall
  Delete "$LOCALAPPDATA\openfish-desktop-updater\installer.exe"
  RMDir "$LOCALAPPDATA\openfish-desktop-updater"
!macroend

!ifndef BUILD_UNINSTALLER
  ; the folder page: where it goes, that her data is elsewhere, and why "Install" can be grey
  !define MUI_DIRECTORYPAGE_TEXT_TOP "$(ofDirTop)"

  !macro customHeader
    LangString ofDirTop 2052 "OpenFish 会装在下面这个文件夹。不想改的话直接点「安装」就行。$\r$\n她的聊天、记忆和设置不在这里，默认在 $PROFILE\.openfish（若修改过数据目录，可在菜单「帮助 → 打开数据文件夹」中查看实际位置），换文件夹、重装都不会丢。$\r$\n需要管理员权限的文件夹（比如 Program Files）装不了，选了那里「安装」会变灰。"
    LangString ofDirTop 1028 "OpenFish 會裝在下面這個資料夾。不想改的話直接點「安裝」就行。$\r$\n她的聊天、記憶和設定不在這裡，預設在 $PROFILE\.openfish（若修改過資料目錄，可在選單「說明 → 打開存資料的資料夾」中查看實際位置），換資料夾、重裝都不會丟。$\r$\n需要系統管理員權限的資料夾（例如 Program Files）裝不了，選了那裡「安裝」會變灰。"
    LangString ofDirTop 1033 "OpenFish will be installed in the folder below. If you don't mind where, just click Install.$\r$\nHer chats, memories and settings are kept separately — by default in $PROFILE\.openfish (if you changed the data folder, check Help → Open Data Folder in the menu) — so changing the folder or reinstalling never loses them.$\r$\nFolders that need administrator rights (such as Program Files) can't be used: Install stays grey there."
    LangString ofDirTop 1041 "OpenFish は下のフォルダにインストールされます。変更不要であればそのまま「インストール」をクリックしてください。$\r$\nチャット・記憶・設定はここではなく別フォルダに保存されます（既定は $PROFILE\.openfish、変更している場合はメニューの「ヘルプ → データフォルダを開く」で確認可能）。インストール先を変えても再インストールしても消えません。$\r$\n管理者権限が必要なフォルダ（Program Files など）にはインストールできず、「インストール」ボタンが無効になります。"
  !macroend

  ; Called by the folder page whenever the path changes; Abort greys out "Install". OpenFish installs without admin
  ; rights, so a folder this user can't write to (Program Files, Windows, a drive that isn't there) is refused here
  ; instead of failing halfway (the check itself: installer-dircheck.nsh, also run by desktop/scripts/win-installer-test.mjs).
  !include "installer-dircheck.nsh"
  Function .onVerifyInstDir
    Push $INSTDIR
    Call ofDirWritable
    Exch $R0
    StrCmp $R0 "1" +3
      Pop $R0
      Abort
    Pop $R0
  FunctionEnd
!endif
