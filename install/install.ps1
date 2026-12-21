# Installs the HeyRobin CLI __VERSION__ on Windows. Run it in PowerShell:
#
#   irm __BASE__/install.ps1 | iex
#
# It downloads one file for this machine from __BASE__, checks it against the SHA-256 written below, puts heyrobin.exe
# in your user folder and adds that folder to your PATH. No administrator rights, and nothing else is installed.
# Set HEYROBIN_INSTALL_DIR to pick another folder, or HEYROBIN_NO_MODIFY_PATH=1 to leave PATH alone.
# scripts/release.mjs writes this file; the template is cli/install/install.ps1.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $version = '__VERSION__'
  $base = '__BASE__'
  $files = @{
__FILES__
  }

  function Add-UserPath([string]$Folder, [string]$Key = 'HKCU:\Environment') {
    # Read and write the raw value, so entries such as %USERPROFILE%\bin stay as they are.
    $item = Get-Item -LiteralPath $Key
    $current = [string]$item.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $parts = @($current -split ';' | Where-Object { $_ })
    foreach ($part in $parts) {
      if ([Environment]::ExpandEnvironmentVariables($part).TrimEnd('\') -ieq $Folder.TrimEnd('\')) { return $false }
    }
    $kind = if ($current) { $item.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    Set-ItemProperty -LiteralPath $Key -Name 'Path' -Value (($parts + $Folder) -join ';') -Type $kind
    if ($Key -eq 'HKCU:\Environment') {
      # Setting a user variable tells Explorer and new terminals that the environment changed.
      [Environment]::SetEnvironmentVariable('HEYROBIN_INSTALL_PING', '1', 'User')
      [Environment]::SetEnvironmentVariable('HEYROBIN_INSTALL_PING', $null, 'User')
    }
    return $true
  }

  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  $target = switch ($arch) { 'AMD64' { 'windows-x64' } 'ARM64' { 'windows-arm64' } default { '' } }
  # Windows on Arm runs the x64 file when a release has no Arm one.
  if ($target -eq 'windows-arm64' -and -not $files.ContainsKey($target)) { $target = 'windows-x64' }
  if (-not $files.ContainsKey($target)) { throw "HeyRobin CLI $version has no file for $arch Windows." }
  $file, $sum, $size = $files[$target]

  $dir = if ($env:HEYROBIN_INSTALL_DIR) { $env:HEYROBIN_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\HeyRobin' }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $exe = Join-Path $dir 'heyrobin.exe'
  $packed = Join-Path $dir '.heyrobin-download.gz'
  $fresh = Join-Path $dir '.heyrobin-download.exe'

  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Write-Host "Downloading HeyRobin CLI $version ($([math]::Max(1, [math]::Round($size / 1MB))) MB)..."
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$version/$file" -OutFile $packed
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $packed).Hash.ToLowerInvariant()
    if ($actual -ne $sum -or (Get-Item -LiteralPath $packed).Length -ne $size) {
      throw "The download doesn't match the SHA-256 in this script, so nothing was installed."
    }

    $in = [IO.File]::OpenRead($packed)
    try {
      $gzip = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
      $out = [IO.File]::Create($fresh)
      try { $gzip.CopyTo($out) } finally { $out.Dispose(); $gzip.Dispose() }
    } finally { $in.Dispose() }

    if (Test-Path -LiteralPath $exe) {
      # A running heyrobin.exe can't be overwritten but can be renamed; the next start removes the .old file.
      $old = "$exe.old"
      if (Test-Path -LiteralPath $old) {
        try { Remove-Item -LiteralPath $old -Force } catch { throw "Close the open heyrobin windows and run this again." }
      }
      Move-Item -LiteralPath $exe -Destination $old
    }
    Move-Item -LiteralPath $fresh -Destination $exe
    Set-Content -LiteralPath (Join-Path $dir 'heyrobincli.cmd') -Value '@"%~dp0heyrobin.exe" %*' -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $dir 'robin.cmd') -Value '@"%~dp0heyrobin.exe" %*' -Encoding ASCII
  } finally {
    Remove-Item -LiteralPath $packed, $fresh -Force -ErrorAction SilentlyContinue
  }

  $got = & $exe --version
  if ("$got".Trim() -ne $version) { throw "heyrobin.exe was installed but answered '$got' instead of $version." }

  $added = $false
  if (-not $env:HEYROBIN_NO_MODIFY_PATH) { $added = Add-UserPath $dir }
  if (-not (@($env:Path -split ';') -contains $dir)) { $env:Path = "$env:Path;$dir" }

  Write-Host "HeyRobin CLI $version is installed in $dir."
  if ($added) { Write-Host "Added that folder to your PATH. Other terminals that are already open need restarting to see heyrobin." }
  elseif ($env:HEYROBIN_NO_MODIFY_PATH) { Write-Host "PATH was left alone; run it as $exe." }
  Write-Host 'Next: heyrobin login'
}
