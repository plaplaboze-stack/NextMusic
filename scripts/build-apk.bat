@echo off
setlocal EnableExtensions EnableDelayedExpansion
title NextMusic - One-click Build

set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
set "ROOT_FWD=%ROOT:\=/%"

echo ============================================
echo  NextMusic one-click build
echo  Root: %ROOT%
echo ============================================

rem ---------- locate Android SDK ----------
set "SDK_DIR="
if defined ANDROID_HOME set "SDK_DIR=%ANDROID_HOME%"
if not defined SDK_DIR if defined ANDROID_SDK_ROOT set "SDK_DIR=%ANDROID_SDK_ROOT%"
if not defined SDK_DIR if exist "%LOCALAPPDATA%\Android\Sdk" set "SDK_DIR=%LOCALAPPDATA%\Android\Sdk"
if not defined SDK_DIR (
  echo [ERROR] Android SDK not found. Set ANDROID_HOME.
  exit /b 1
)
echo [SDK] %SDK_DIR%

set "BT_DIR="
if exist "%SDK_DIR%\build-tools" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%SDK_DIR%\build-tools" 2^>nul') do (
    if not defined BT_DIR set "BT_DIR=%SDK_DIR%\build-tools\%%D"
  )
)
if not defined BT_DIR (
  echo [ERROR] No build-tools found in %SDK_DIR%\build-tools
  exit /b 1
)
echo [BT ] %BT_DIR%
set "PATH=%BT_DIR%;%PATH%"

rem ---------- locate android.jar ----------
set "ANDROID_JAR="
if exist "%SDK_DIR%\platforms\android-34\android.jar" set "ANDROID_JAR=%SDK_DIR%\platforms\android-34\android.jar"
if not defined ANDROID_JAR if exist "%USERPROFILE%\.android_build\android-34.jar" set "ANDROID_JAR=%USERPROFILE%\.android_build\android-34.jar"
if not defined ANDROID_JAR (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%SDK_DIR%\platforms" 2^>nul') do (
    if not defined ANDROID_JAR if exist "%SDK_DIR%\platforms\%%D\android.jar" set "ANDROID_JAR=%SDK_DIR%\platforms\%%D\android.jar"
  )
)
if not defined ANDROID_JAR (
  echo [ERROR] android.jar not found. Install Android platform, e.g. android-34.
  exit /b 1
)
echo [JAR] %ANDROID_JAR%

rem ---------- locate JDK ----------
set "JAVAC="
if defined JAVA_HOME if exist "%JAVA_HOME%\bin\javac.exe" set "JAVAC=%JAVA_HOME%\bin\javac.exe"
if not defined JAVAC (
  for /f "delims=" %%J in ('where javac 2^>nul') do (
    if not defined JAVAC set "JAVAC=%%J"
  )
)
if not defined JAVAC (
  echo [ERROR] javac not found. Install JDK 11+ and set JAVA_HOME.
  exit /b 1
)
for %%J in ("%JAVAC%") do set "JAVA_BIN=%%~dpJ"
set "PATH=%JAVA_BIN%;%PATH%"
echo [JDK] %JAVAC%

rem ---------- keystore ----------
set "KEYSTORE=%USERPROFILE%\.android_build\debug.keystore"
if not exist "%KEYSTORE%" (
  echo [KEY] Generating debug keystore...
  if not exist "%USERPROFILE%\.android_build" mkdir "%USERPROFILE%\.android_build"
  "%JAVA_BIN%keytool.exe" -genkeypair -v -keystore "%KEYSTORE%" -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US" >nul
  if errorlevel 1 (
    echo [ERROR] Failed to generate debug keystore.
    exit /b 1
  )
)

rem ---------- web-ui bundle ----------
if exist "%ROOT%\web-ui\src\app.tsx" (
  set "ESBUILD="
  if exist "%ROOT%\web-ui\node_modules\.bin\esbuild.cmd" set "ESBUILD=%ROOT%\web-ui\node_modules\.bin\esbuild.cmd"
  if not defined ESBUILD (
    for /f "delims=" %%E in ('where esbuild 2^>nul') do (
      if not defined ESBUILD set "ESBUILD=%%E"
    )
  )
  if not defined ESBUILD (
    where npx >nul 2>&1
    if not errorlevel 1 (
      echo [WEB] esbuild not installed - using npx ^(may download^)...
      set "ESBUILD=npx --yes esbuild"
    )
  )
  if not defined ESBUILD (
    echo [ERROR] Node.js / npx not found. Install Node.js to build web-ui.
    exit /b 1
  )
  if not exist "%ROOT%\web-ui\node_modules" (
    echo [WEB] Installing web-ui dependencies ^(npm ci^)...
    pushd "%ROOT%\web-ui"
    call npm ci --no-audit --no-fund
    if errorlevel 1 (
      echo [WEB] npm ci failed, trying npm install...
      call npm install --no-audit --no-fund
      if errorlevel 1 (
        popd
        echo [ERROR] Could not install web-ui dependencies.
        exit /b 1
      )
    )
    popd
  )
  echo [WEB] Bundling web-ui -^> android-apk/assets/lg-real.js ...
  pushd "%ROOT%\web-ui"
  call !ESBUILD! src/app.tsx --bundle --minify --format=iife --jsx=automatic "--alias:@=%ROOT_FWD%/web-ui/src" --outfile="%ROOT%/android-apk/assets/lg-real.js"
  if errorlevel 1 (
    popd
    echo [ERROR] esbuild bundling failed.
    exit /b 1
  )
  popd
)

rem ---------- android build ----------
pushd "%ROOT%\android-apk"
if exist build rmdir /s /q build
mkdir build\flat build\gen build\classes build\dex

echo [AAPT2] Compiling resources...
aapt2 compile "res\mipmap-xxxhdpi\ic_launcher.png" -o "build\flat"
if errorlevel 1 goto :fail

set "FLAT="
for %%F in ("build\flat\*.flat") do set FLAT=!FLAT! "%%~fF"
if not defined FLAT (
  echo [ERROR] No compiled resources.
  goto :fail
)

echo [AAPT2] Linking APK...
aapt2 link -o "build\unsigned.apk" --manifest AndroidManifest.xml -A assets -I "%ANDROID_JAR%" --java "build\gen" !FLAT!
if errorlevel 1 goto :fail

echo [JAVAC] Compiling Java sources...
"%JAVAC%" -encoding UTF-8 -source 11 -target 11 -cp "%ANDROID_JAR%" -d "build\classes" src\com\pulsemusic\host\*.java build\gen\com\pulsemusic\host\R.java
if errorlevel 1 goto :fail

echo [D8] Dexing classes...
set "N_CLASS="
for /r "build\classes" %%C in (*.class) do set /a N_CLASS+=1 >nul
if not defined N_CLASS set "N_CLASS=0"
if "%N_CLASS%"=="0" (
  echo [ERROR] No compiled classes.
  goto :fail
)
if not exist "build\classes\com\pulsemusic\host\*.class" (
  echo [ERROR] Expected class package com.pulsemusic.host not found.
  goto :fail
)
rem d8 argfiles cannot quote paths with spaces; pack classes into a jar and pass it directly.
if exist "build\classes.jar" del /q "build\classes.jar"
pushd "build\classes"
"%JAVA_BIN%jar.exe" cf "..\classes.jar" .
if errorlevel 1 (
  popd
  goto :fail
)
popd
call d8 --min-api 26 --lib "%ANDROID_JAR%" --output "build\dex" "build\classes.jar"
if errorlevel 1 goto :fail
if not exist "build\dex\classes.dex" (
  echo [ERROR] d8 produced no classes.dex.
  goto :fail
)

echo [ZIP] Adding classes.dex to APK...
powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::Open((Resolve-Path 'build\unsigned.apk').Path,'Update'); [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Resolve-Path 'build\dex\classes.dex').Path,'classes.dex') | Out-Null; $z.Dispose()"
if errorlevel 1 goto :fail

echo [ALIGN] zipalign...
zipalign -f -p 4 "build\unsigned.apk" "build\aligned.apk"
if errorlevel 1 goto :fail
move /y "build\aligned.apk" "build\unsigned.apk" >nul

echo [SIGN] Signing APK...
call apksigner sign --ks "%KEYSTORE%" --ks-pass pass:android --v4-signing-enabled true --out "%ROOT%\NextMusic.apk" "build\unsigned.apk"
if errorlevel 1 goto :fail

echo [VERIFY] Verifying signature...
call apksigner verify --print-certs "%ROOT%\NextMusic.apk"
if errorlevel 1 goto :fail

echo.
echo ============================================
echo  BUILD OK
for %%A in ("%ROOT%\NextMusic.apk") do echo  APK: %%~fA  ^(%%~zA bytes^)
aapt2 dump badging "%ROOT%\NextMusic.apk" | findstr /b "package:"
echo ============================================
popd
exit /b 0

:fail
echo.
echo [FAILED] Build failed.
popd
exit /b 1
