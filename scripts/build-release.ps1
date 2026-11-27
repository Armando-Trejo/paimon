# Compila la APK de producción firmada.
# Uso:  powershell -File scripts\build-release.ps1 [-AndroidDir <carpeta android>]
#
# La llave vive en la bóveda local (%LOCALAPPDATA%\Inedito-Boveda): el .jks y su
# clave cifrada con DPAPI ("paimon-release-key"). Aquí solo se pasan a Gradle
# como variables de entorno de este proceso; nunca se imprimen ni se escriben.
param([string]$AndroidDir = (Join-Path $PSScriptRoot "..\android"))
$ErrorActionPreference = "Stop"
$a = & "E:\INEDITO\boveda\obtener-acceso.ps1" -Nombre paimon-release-key
$env:PAIMON_KEYSTORE = $a.Url
$env:PAIMON_KEY_ALIAS = $a.Credencial.UserName
$env:PAIMON_KEYSTORE_PASSWORD = $a.Credencial.GetNetworkCredential().Password
try {
  Push-Location $AndroidDir
  # Gradle escribe avisos por stderr; en PowerShell 5.1 con "Stop" eso aborta.
  $ErrorActionPreference = "Continue"
  & .\gradlew.bat assembleRelease -q 2>&1 | Where-Object { $_ -match 'error|FAIL' } | ForEach-Object { "$_" }
  $ErrorActionPreference = "Stop"
  if ($LASTEXITCODE -ne 0) { throw "Gradle falló ($LASTEXITCODE)" }
  Get-Item "app\build\outputs\apk\release\app-release.apk" | Select-Object FullName, Length
} finally {
  Pop-Location
  Remove-Item Env:PAIMON_KEYSTORE_PASSWORD, Env:PAIMON_KEYSTORE, Env:PAIMON_KEY_ALIAS -ErrorAction SilentlyContinue
}
