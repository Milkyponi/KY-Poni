Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "KY-Poni"
Icon "../src-tauri/icons/icon.ico"
OutFile "${OUTPUT}"
SetCompressor /SOLID lzma
Section
 InitPluginsDir
 SetOutPath "$PLUGINSDIR"
 File "${BINDIR}/ky-poni.exe"
 File "${BINDIR}/WebView2Loader.dll"
 System::Call 'Kernel32::SetEnvironmentVariableW(w "PORTABLE_EXECUTABLE_FILE",w "$EXEPATH") i.r0'
 ExecWait '"$PLUGINSDIR\ky-poni.exe"' $0
 SetErrorLevel $0
SectionEnd
