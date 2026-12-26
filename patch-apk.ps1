# SyncWatch v12 · APK 增量补丁（不跑 gradle / 不重编译 native）
# 用途：把 server/index.js、server/network-video.js 打进现有 APK，
#       派生 mobile-index.js、重算 runtime-version.txt、重签名并校验。
# 用法（在仓库根目录执行）：
#   powershell -ExecutionPolicy Bypass -File mobile\..\SyncWatch前端完全重做\patch-apk.ps1 -Apk dist\SyncWatch-Android-v2.4.4-universal.apk
# 前提：Android SDK build-tools 35.0.0（zipalign/apksigner）与 mobile\.keys\ 下的
#       release keystore；改 zip 会让 v2 签名失效，必须重签。
param(
  [string]$Apk = '',
  [string]$RepositoryRoot = '',
  [string]$BuildTools = '',
  [string]$KeyStore = '',
  [string]$KeyProperties = '',
  [switch]$NoSign
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $RepositoryRoot) { $RepositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptDir '..')) }
$mobileDir = Join-Path $RepositoryRoot 'mobile'
$serverDir = Join-Path $RepositoryRoot 'server'
$publicDir = Join-Path $RepositoryRoot 'public'
if (-not $Apk) { $Apk = Join-Path $RepositoryRoot 'dist\SyncWatch-Android-v2.4.4-universal.apk' }
$Apk = [System.IO.Path]::GetFullPath($Apk)
if (-not (Test-Path -LiteralPath $Apk -PathType Leaf)) { throw "APK 不存在: $Apk" }
foreach ($required in @((Join-Path $serverDir 'index.js'), (Join-Path $serverDir 'network-video.js'),
                        (Join-Path $mobileDir 'app\build.gradle'))) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "缺少文件: $required" }
}
if (-not $BuildTools) {
  $sdk = $env:ANDROID_HOME; if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
  if (-not $sdk) { throw '请设置 ANDROID_HOME 或用 -BuildTools 指定 build-tools 目录' }
  $BuildTools = Join-Path $sdk 'build-tools\35.0.0'
}
$zipalign = Join-Path $BuildTools 'zipalign.exe'
$apksigner = Join-Path $BuildTools 'apksigner.bat'
if (-not $KeyStore) { $KeyStore = Join-Path $mobileDir '.keys\syncwatch-release.jks' }
if (-not $KeyProperties) { $KeyProperties = Join-Path $mobileDir '.keys\release.properties' }

function Get-Sha256Hex([byte[]]$bytes) {
  $a = [System.Security.Cryptography.SHA256]::Create()
  try { return ([System.BitConverter]::ToString($a.ComputeHash($bytes)) -replace '-', '').ToUpperInvariant() }
  finally { $a.Dispose() }
}
function Get-FileSha256Hex([string]$path) {
  $a = [System.Security.Cryptography.SHA256]::Create()
  $s = [System.IO.File]::OpenRead($path)
  try { return ([System.BitConverter]::ToString($a.ComputeHash($s)) -replace '-', '').ToUpperInvariant() }
  finally { $s.Dispose(); $a.Dispose() }
}
function Read-KeyProps([string]$path) {
  $h = @{}
  foreach ($line in [System.IO.File]::ReadAllLines($path)) {
    $t = $line.Trim()
    if ($t -and -not $t.StartsWith('#') -and $t.Contains('=')) {
      $i = $t.IndexOf('='); $h[$t.Substring(0,$i).Trim()] = $t.Substring($i+1).Trim()
    }
  }
  return $h
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Read-Utf8([string]$path) { return [System.IO.File]::ReadAllText($path, $utf8) }
function Set-Utf8([string]$path, [string]$text) { [System.IO.File]::WriteAllText($path, $text, $utf8) }

# ---- 1. 派生 mobile-index.js（与 build.gradle / Get-ExpectedMobileServerSha256 完全一致） ----
$gradleText = Read-Utf8 (Join-Path $mobileDir 'app\build.gradle')
$compat = [regex]::Match($gradleText, '(?m)^\s*def mobileValidationLine = ''([^''\r\n]+)''\s*$')
if (-not $compat.Success) { throw 'build.gradle 中缺少 def mobileValidationLine' }
$mobileValidationLine = $compat.Groups[1].Value
$serverText = Read-Utf8 (Join-Path $serverDir 'index.js')
$sourceLine = [regex]::Match($serverText, '(?m)^function validUsername\(value\)[^\r\n]*')
if (-not $sourceLine.Success) { throw 'server/index.js 中找不到 function validUsername(value) 行' }
$mobileServerText = $serverText.Remove($sourceLine.Index, $sourceLine.Length).Insert($sourceLine.Index, $mobileValidationLine)
$expectedMobileServerHash = Get-Sha256Hex ($utf8.GetBytes($mobileServerText))
Write-Host "mobile-index.js 期望 SHA256: $expectedMobileServerHash"

# ---- 2. 备份 ----
$work = Join-Path ([System.IO.Path]::GetDirectoryName($Apk)) ('.patch-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$stage = Join-Path $work 'patched.apk'
Copy-Item -LiteralPath $Apk -Destination $stage -Force
Write-Host "已备份原 APK（未改动）: $Apk"

$entryNames = @{
  'assets/syncwatch/server/index.js'         = (Join-Path $serverDir 'index.js')
  'assets/syncwatch/server/network-video.js' = (Join-Path $serverDir 'network-video.js')
}
$payloads = @{}
$payloads['assets/syncwatch/server/index.js'] = $utf8.GetBytes($serverText)
$payloads['assets/syncwatch/server/network-video.js'] = $utf8.GetBytes((Read-Utf8 (Join-Path $serverDir 'network-video.js')))
$payloads['assets/syncwatch/server/mobile-index.js'] = $utf8.GetBytes($mobileServerText)

function Write-ZipEntries([string]$zipPath, [hashtable]$data) {
  $archive = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Update)
  try {
    foreach ($name in $data.Keys) {
      $existing = $archive.GetEntry($name)
      if ($existing) { $existing.Delete() }
      $entry = $archive.CreateEntry($name, [System.IO.Compression.CompressionLevel]::Optimal)
      $s = $entry.Open()
      try { $bytes = $data[$name]; $s.Write($bytes, 0, $bytes.Length) } finally { $s.Dispose() }
    }
  } finally { $archive.Dispose() }
}
Write-ZipEntries $stage $payloads

# ---- 3. 重算 runtime-version.txt（与 gradle prepareMobileServerAssets / Assert-ApkPayload 同算法） ----
function Compute-RuntimeMarker([string]$zipPath) {
  $archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  $digest = [System.Security.Cryptography.SHA256]::Create()
  try {
    $names = @($archive.Entries | Where-Object {
      $_.FullName.StartsWith('assets/syncwatch/', [StringComparison]::Ordinal) -and
      $_.FullName -ne 'assets/syncwatch/runtime-version.txt' -and
      -not $_.FullName.EndsWith('/') -and
      -not ($_.FullName.Substring('assets/syncwatch/'.Length).Split('/') | Where-Object { $_.StartsWith('.') })
    } | ForEach-Object { $_.FullName })
    [Array]::Sort($names, [StringComparer]::Ordinal)
    foreach ($name in $names) {
      # gradle 与 build-apk.ps1 都用去掉 assets/syncwatch/ 前缀的相对名参与摘要
      $nb = [Text.Encoding]::UTF8.GetBytes($name.Substring('assets/syncwatch/'.Length))
      $digest.TransformBlock($nb, 0, $nb.Length, $nb, 0) | Out-Null
      $e = $archive.GetEntry($name)
      $s = $e.Open()
      try {
        $buf = New-Object byte[] (64 * 1024)
        while (($count = $s.Read($buf, 0, $buf.Length)) -gt 0) {
          $digest.TransformBlock($buf, 0, $count, $buf, 0) | Out-Null
        }
      } finally { $s.Dispose() }
    }
    $empty = [byte[]]@()
    $digest.TransformFinalBlock($empty, 0, 0) | Out-Null
    return ([System.BitConverter]::ToString($digest.Hash) -replace '-', '').ToLowerInvariant()
  } finally { $digest.Dispose(); $archive.Dispose() }
}
$marker = Compute-RuntimeMarker $stage
Write-Host "runtime-version.txt = $marker"
$m = @{ 'assets/syncwatch/runtime-version.txt' = $utf8.GetBytes($marker) }
Write-ZipEntries $stage $m

# ---- 4. 自检（与 build-apk.ps1 Assert-ApkPayload 同口径） ----
$check = Compute-RuntimeMarker $stage
if ($check -cne $marker) { throw "摘要自检失败: $check != $marker" }
$archive = [System.IO.Compression.ZipFile]::OpenRead($stage)
try {
  foreach ($name in $entryNames.Keys) {
    $e = $archive.GetEntry($name)
    if (-not $e) { throw "APK 缺少条目: $name" }
    $ms = New-Object System.IO.MemoryStream
    $s = $e.Open(); try { $s.CopyTo($ms) } finally { $s.Dispose() }
    $actual = Get-Sha256Hex ($ms.ToArray()); $ms.Dispose()
    $expected = Get-FileSha256Hex $entryNames[$name]
    if ($actual -ne $expected) { throw "server 源与 APK 不一致: $name ($actual != $expected)" }
  }
  $e = $archive.GetEntry('assets/syncwatch/server/mobile-index.js')
  $ms = New-Object System.IO.MemoryStream
  $s = $e.Open(); try { $s.CopyTo($ms) } finally { $s.Dispose() }
  $actual = Get-Sha256Hex ($ms.ToArray()); $ms.Dispose()
  if ($actual -ne $expectedMobileServerHash) { throw "mobile-index.js 与派生源不一致: $actual" }
  $publicMismatch = 0
  foreach ($f in (Get-ChildItem -LiteralPath $publicDir -Recurse -File)) {
    $rel = $f.FullName.Substring($publicDir.Length).TrimStart('\','/') -replace '\\','/'
    $e = $archive.GetEntry("assets/syncwatch/public/$rel")
    if (-not $e) { $publicMismatch++; continue }
    $ms = New-Object System.IO.MemoryStream
    $s = $e.Open(); try { $s.CopyTo($ms) } finally { $s.Dispose() }
    $a = Get-Sha256Hex ($ms.ToArray()); $ms.Dispose()
    if ($a -ne (Get-FileSha256Hex $f.FullName)) { $publicMismatch++ }
  }
  if ($publicMismatch) { Write-Host "警告: $publicMismatch 个 public 资源与仓库不一致（前端可能未一起打包）" -ForegroundColor Yellow }
} finally { $archive.Dispose() }
Write-Host 'assets 校验通过（server / mobile-index / runtime-version / public）'

if ($NoSign) {
  Write-Host "已生成未签名补丁包: $stage" -ForegroundColor Yellow
  Write-Host '仅用于检查；必须自行 zipalign + apksigner 重签后才能安装。'
  exit 0
}
if (-not (Test-Path -LiteralPath $zipalign -PathType Leaf)) { throw "zipalign 不存在: $zipalign" }
if (-not (Test-Path -LiteralPath $apksigner -PathType Leaf)) { throw "apksigner 不存在: $apksigner" }
if (-not (Test-Path -LiteralPath $KeyStore -PathType Leaf)) { throw "release keystore 不存在: $KeyStore" }
if (-not (Test-Path -LiteralPath $KeyProperties -PathType Leaf)) { throw "release.properties 不存在: $KeyProperties" }
$keys = Read-KeyProps $KeyProperties
foreach ($k in @('storePassword','keyPassword','keyAlias')) { if (-not $keys[$k]) { throw "release.properties 缺少 $k" } }

# ---- 5. 对齐 + 重签 ----
$aligned = Join-Path $work 'aligned.apk'
& $zipalign -p -f 4 $stage $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }
$signed = Join-Path $work 'signed.apk'
Copy-Item -LiteralPath $aligned -Destination $signed -Force
& $apksigner sign --ks $KeyStore --ks-key-alias $keys.keyAlias `
  --ks-pass "pass:$($keys.storePassword)" --key-pass "pass:$($keys.keyPassword)" `
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true $signed
if ($LASTEXITCODE -ne 0) { throw 'apksigner sign 失败' }
$report = Join-Path $work 'verify.txt'
& $apksigner verify --verbose --print-certs $signed 1> $report
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify 失败' }
$text = [System.IO.File]::ReadAllText($report)
if ($text -notmatch '(?m)^Verified using v2 scheme \(APK Signature Scheme v2\): true\s*$' -or
    $text -notmatch '(?m)^Number of signers: 1\s*$') { throw 'v2 签名或签名者数量校验失败' }
Write-Host 'v2 签名校验通过'

# ---- 6. 替换交付 APK ----
$finalHash = Get-FileSha256Hex $signed
[System.IO.File]::Copy($signed, $Apk, $true)
Write-Host "完成: $Apk" -ForegroundColor Green
Write-Host "SHA256: $finalHash" -ForegroundColor Green
Write-Host '重新安装该 APK（签名若与原不同需先卸载），启动手机服务器后跑：'
Write-Host '  bash check-server.sh http://手机IP:20311'
