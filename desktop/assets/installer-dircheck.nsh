; Can this user install into a folder? Push the folder, Call ofDirWritable, Pop "1" (yes) or "0" (no).
; It makes and removes an empty test folder in the nearest folder that exists, so nothing is left behind and a folder
; that does not exist yet (the usual case) is judged by where it would be made. A drive that isn't there is a "no".
; Used by the folder page of the installer (installer.nsh) and by desktop/scripts/win-installer-test.mjs.
!include FileFunc.nsh

Function ofDirWritable
  Exch $R0 ; the folder
  Push $R1
  find:
    IfFileExists "$R0\*.*" found
    ${GetParent} $R0 $R1
    StrCmp $R1 "" no
    StrCmp $R1 $R0 no
    StrCpy $R0 $R1
    Goto find
  found:
    RMDir "$R0\.openfish-write-test"
    IfFileExists "$R0\.openfish-write-test\*.*" no
    ClearErrors
    CreateDirectory "$R0\.openfish-write-test"
    IfErrors no
    IfFileExists "$R0\.openfish-write-test\*.*" 0 no
    RMDir "$R0\.openfish-write-test"
    StrCpy $R0 "1"
    Goto done
  no:
    StrCpy $R0 "0"
  done:
  Pop $R1
  Exch $R0
FunctionEnd
