; Included automatically by electron-builder (build/installer.nsh).
;
; The three trees with tens of thousands of small files (the app's node_modules, the npm-based CLIs,
; and Node itself) are packed into resources\payload.tar by afterPack (electron-builder.config.mjs).
; The stock NSIS path writes every file twice (7z extract into a temp folder, then CopyFiles into
; the install dir) and measured 19 min for 46k files with Defender on; one tar extraction of the same
; tree measured 46 s. System32\tar.exe is bsdtar and ships with Windows 10 1803 and later.
!macro customInstall
  IfFileExists "$INSTDIR\resources\payload.tar" unpackPayload donePayload
  unpackPayload:
    DetailPrint "Unpacking components..."
    nsExec::ExecToLog '"$SYSDIR\tar.exe" -xf "$INSTDIR\resources\payload.tar" -C "$INSTDIR\resources"'
    Pop $0
    StrCmp $0 "0" payloadOk payloadFailed
  payloadFailed:
    DetailPrint "Unpacking failed (tar exit $0)"
    MessageBox MB_OK|MB_ICONSTOP "Dazzi could not unpack its components (tar exit code $0). Free some disk space and run the installer again." /SD IDOK
    Abort
  payloadOk:
    Delete "$INSTDIR\resources\payload.tar"
  donePayload:

  ; Clean Windows 11 images ship without Visual C++ 2015-2022 Redistributable (x64),
  ; which causes ONNX Runtime (minsync --features ort / DirectML) to exit with
  ; missing vcruntime140_1.dll / msvcp140.dll. Skip immediately when already present;
  ; otherwise install bundled or official Microsoft vc_redist.x64.exe (best-effort,
  ; non-fatal so offline or non-admin per-user installs still succeed).
  SetRegView 64
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  StrCmp $0 "1" checkVcDlls installVcRedist
  checkVcDlls:
    IfFileExists "$SYSDIR\vcruntime140_1.dll" checkMsvcp installVcRedist
  checkMsvcp:
    IfFileExists "$SYSDIR\msvcp140.dll" doneVcRedist installVcRedist
  installVcRedist:
    DetailPrint "Installing Microsoft Visual C++ 2015-2022 Redistributable (x64)..."
    IfFileExists "$INSTDIR\resources\tools\vc_redist.x64.exe" runBundledVcRedist downloadVcRedist
  runBundledVcRedist:
    ExecWait '"$INSTDIR\resources\tools\vc_redist.x64.exe" /install /passive /norestart' $0
    DetailPrint "VC++ Redistributable (bundled) exit code: $0"
    Goto doneVcRedist
  downloadVcRedist:
    nsExec::ExecToLog '"$SYSDIR\curl.exe" -fsSL --retry 2 --max-time 60 "https://aka.ms/vs/17/release/vc_redist.x64.exe" -o "$PLUGINSDIR\vc_redist.x64.exe"'
    Pop $0
    StrCmp $0 "0" runDownloadedVcRedist vcRedistSkipped
  runDownloadedVcRedist:
    ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /passive /norestart' $0
    Delete "$PLUGINSDIR\vc_redist.x64.exe"
    DetailPrint "VC++ Redistributable exit code: $0"
    Goto doneVcRedist
  vcRedistSkipped:
    DetailPrint "Skipped VC++ Redistributable download (curl exit $0); continuing install."
  doneVcRedist:
!macroend

; Restore Windows File Explorer as the default folder and Win+E handler when Dazzi is uninstalled,
; so removing Dazzi never leaves broken HKCU\Software\Classes commands behind.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Folder\shell\open"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\open"
  DeleteRegKey HKCU "Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}"
  DeleteRegKey HKCU "Software\Classes\*\shell\AutoRAG.ask"
  DeleteRegKey HKCU "Software\Classes\*\shell\AutoRAG.reveal"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\AutoRAG.ask"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\AutoRAG.reveal"
!macroend
