# Packages the built Windows app as an MSIX for the Microsoft Store.
#
# Run on Windows after `tauri build --no-bundle` and `node scripts/package-sidecar.ts`:
#   pwsh scripts/build-msix.ps1 -IdentityName 12345Name.QAStudio -Publisher "CN=..." `
#        -PublisherDisplayName "Akshay Bhat" [-TestSign]
#
# The identity values come from Partner Center → your app → Product identity. The Store signs the
# package itself when you submit it. -TestSign also signs it with a throwaway self-signed
# certificate so you can install and try it locally before submitting (see docs/RELEASING.md).
param(
  [Parameter(Mandatory)] [string] $IdentityName,
  [Parameter(Mandatory)] [string] $Publisher,
  [Parameter(Mandatory)] [string] $PublisherDisplayName,
  [string] $OutDir = 'out',
  [switch] $TestSign
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')

# Windows SDK tools (newest installed version).
$sdkBin = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Directory |
  Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' -and (Test-Path (Join-Path $_.FullName 'x64\makeappx.exe')) } |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $sdkBin) { throw 'Windows SDK (makeappx.exe) not found' }
$tools = Join-Path $sdkBin.FullName 'x64'
Write-Host "Windows SDK tools: $tools"

# Store versions have four parts and the last must be 0.
$conf = Get-Content (Join-Path $root 'apps/desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = "$($conf.version).0"

# Package layout: the exe with its resources next to it, as Tauri expects on Windows.
$layout = Join-Path $root 'target/msix-layout'
if (Test-Path $layout) { Remove-Item $layout -Recurse -Force }
New-Item -ItemType Directory $layout | Out-Null
Copy-Item (Join-Path $root 'target/release/qa-studio.exe') $layout
$resources = Join-Path $root 'apps/desktop/src-tauri/resources'
foreach ($dir in 'runtime', 'sidecar', 'examples', 'demo-app') {
  $src = Join-Path $resources $dir
  if (-not (Test-Path $src)) { throw "Missing $src; run node scripts/package-sidecar.ts first" }
  Copy-Item $src (Join-Path $layout $dir) -Recurse
}
Copy-Item (Join-Path $root 'packaging/msix/Assets') (Join-Path $layout 'Assets') -Recurse

$manifest = (Get-Content (Join-Path $root 'packaging/msix/AppxManifest.xml') -Raw).
  Replace('__IDENTITY_NAME__', [Security.SecurityElement]::Escape($IdentityName)).
  Replace('__PUBLISHER_DISPLAY_NAME__', [Security.SecurityElement]::Escape($PublisherDisplayName)).
  Replace('__PUBLISHER__', [Security.SecurityElement]::Escape($Publisher)).
  Replace('__VERSION__', $version)
Set-Content (Join-Path $layout 'AppxManifest.xml') $manifest -Encoding utf8

# Resource index (resources.pri), so the Store and Start menu pick up the logos.
$priConfig = Join-Path $root 'target/msix-priconfig.xml'
& (Join-Path $tools 'makepri.exe') createconfig /cf $priConfig /dq en-US /o | Out-Host
& (Join-Path $tools 'makepri.exe') new /pr $layout /cf $priConfig /mn (Join-Path $layout 'AppxManifest.xml') /of (Join-Path $layout 'resources.pri') /o | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'makepri failed' }

New-Item -ItemType Directory -Force $OutDir | Out-Null
$msix = Join-Path (Resolve-Path $OutDir) "QA-Studio-$version-x64.msix"
& (Join-Path $tools 'makeappx.exe') pack /d $layout /p $msix /o | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'makeappx failed' }
Write-Host "Built $msix"

if ($TestSign) {
  # A throwaway certificate whose subject matches the manifest's Publisher. Installing the
  # package needs this .cer in Local Machine → Trusted People. Never used for the Store.
  $cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature `
    -FriendlyName 'QA Studio MSIX test signing' -CertStoreLocation 'Cert:\CurrentUser\My' `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  $pfx = Join-Path $root 'target/msix-test.pfx'
  $password = ConvertTo-SecureString -String 'qastudio-test' -Force -AsPlainText
  Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $password | Out-Null
  Export-Certificate -Cert $cert -FilePath (Join-Path $OutDir 'QA-Studio-test-certificate.cer') | Out-Null
  & (Join-Path $tools 'signtool.exe') sign /fd SHA256 /f $pfx /p 'qastudio-test' $msix | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'signtool failed' }
  Remove-Item $pfx
  Write-Host 'Test-signed. Install QA-Studio-test-certificate.cer into Local Machine → Trusted People first.'
}
