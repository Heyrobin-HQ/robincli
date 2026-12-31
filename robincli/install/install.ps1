# Installs RobinCLI __VERSION__ on Windows. Run it in PowerShell:
#
#   $p="$env:TEMP\\robincode-install.ps1"; irm __BASE__.ps1 -OutFile $p; Get-Content $p; & $p
#
# It downloads one file from __BASE__, checks it against the SHA-256 written below, puts RobinCLI in your user folder
# and adds that folder to your PATH. No administrator rights, no Node needed. Set ROBINCODE_INSTALL_DIR to pick another
# folder, or ROBINCODE_NO_MODIFY_PATH=1 to leave PATH alone.
# scripts/pack.mjs writes this file; the template is robincli/install/install.ps1.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $version = '__VERSION__'
  $base = '__BASE__'
  $files = @{
__FILES__
  }

  function Add-UserPath([string]$Folder, [string]$Key) {
    # Read and write the raw value, so entries such as %USERPROFILE%\bin stay as they are.
    $item = Get-Item -LiteralPath $Key
    $current = [string]$item.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $parts = @($current -split ';' | Where-Object { $_ })
    foreach ($part in $parts) {
      if ([Environment]::ExpandEnvironmentVariables($part).TrimEnd('\') -ieq $Folder) { return $false }
    }
    $kind = if ($current) { $item.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    Set-ItemProperty -LiteralPath $Key -Name 'Path' -Value (($parts + $Folder) -join ';') -Type $kind
    if ($Key -eq 'HKCU:\Environment') {
      # Setting a user variable tells Explorer and new terminals that the environment changed.
      [Environment]::SetEnvironmentVariable('ROBINCODE_INSTALL_PING', '1', 'User')
      [Environment]::SetEnvironmentVariable('ROBINCODE_INSTALL_PING', $null, 'User')
    }
    return $true
  }

  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  # Windows on Arm runs the x64 program.
  if (($arch -ne 'AMD64' -and $arch -ne 'ARM64') -or -not $files.ContainsKey('windows-x64')) { throw "RobinCLI $version has no file for $arch Windows." }
  $file, $sum, $size = $files['windows-x64']

  $dir = if ($env:ROBINCODE_INSTALL_DIR) { $env:ROBINCODE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\RobinCode' }
  $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir).TrimEnd('\')
  $work = Join-Path $dir ".download-$PID"
  New-Item -ItemType Directory -Force -Path $work, (Join-Path $dir 'versions') | Out-Null
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    # A window sees the percent move at the end of this line. A log gets the line once.
    $said = "Downloading RobinCLI $version ($([math]::Round($size / 1MB)) MB)..."
    $moves = $Host.Name -eq 'ConsoleHost' -and -not [Console]::IsOutputRedirected
    Write-Host $said -NoNewline:$moves
    $packed = Join-Path $work $file
    # Not Invoke-WebRequest: Windows PowerShell is many times slower with its progress bar on.
    $request = [Net.WebRequest]::Create("$base/$version/$file")
    $request.UserAgent = 'RobinCLI-install'
    # The file comes from this address itself: a redirect is not followed.
    $request.AllowAutoRedirect = $false
    $response = $request.GetResponse()
    try {
      if ([int]$response.StatusCode -ne 200) { throw 'The download did not finish. Nothing was installed.' }
      $from = $response.GetResponseStream()
      $to = [IO.File]::Create($packed)
      try {
        $buffer = New-Object byte[] 262144
        $here = 0
        $shown = -1
        $since = [Diagnostics.Stopwatch]::StartNew()
        while (($read = $from.Read($buffer, 0, $buffer.Length)) -gt 0) {
          $to.Write($buffer, 0, $read)
          $here += $read
          $percent = [math]::Floor(100 * $here / $size)
          # Five times a second is movement enough, and writing to a window costs time.
          if ($moves -and $percent -ne $shown -and ($percent -eq 100 -or $since.ElapsedMilliseconds -ge 200)) { Write-Host "`r$said $percent%" -NoNewline; $shown = $percent; $since.Restart() }
        }
      } finally { $to.Dispose() }
    } finally {
      $response.Dispose()
      if ($moves) { Write-Host '' }
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $packed).Hash.ToLowerInvariant() -ne $sum -or (Get-Item -LiteralPath $packed).Length -ne $size) {
      throw "The download doesn't match the SHA-256 in this script, so nothing was installed."
    }
    # Windows' own tar, by its full path. It gets short names, as it fails on letters outside its code page.
    Push-Location -LiteralPath $work
    try { & "$env:SystemRoot\System32\tar.exe" -xf $file } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw 'The download could not be unpacked. Nothing was installed.' }

    $own = Join-Path $dir "versions\$version"
    if (Test-Path -LiteralPath $own) {
      # A window that runs it keeps its files. The folder can still be renamed, and RobinCLI removes it later.
      try { Rename-Item -LiteralPath $own -NewName "$version.old-$PID" }
      catch { throw 'Close the open RobinCLI windows and run this again.' }
    }
    try { Move-Item -LiteralPath (Join-Path $work 'robincode') -Destination $own }
    catch {
      # `current` may name this folder: it goes back.
      if (Test-Path -LiteralPath "$own.old-$PID") { Rename-Item -LiteralPath "$own.old-$PID" -NewName $version }
      throw 'The new version could not be put in place, so nothing was changed. Run this again.'
    }

    foreach ($name in 'robin.exe', 'robincode.exe') {
      $exe = Join-Path $dir $name
      if (Test-Path -LiteralPath $exe) {
        # A running .exe can't be overwritten but can be renamed.
        Remove-Item -LiteralPath "$exe.old" -Force -ErrorAction SilentlyContinue
        try { Move-Item -LiteralPath $exe -Destination "$exe.old" -Force }
        catch { throw 'Close the open RobinCLI windows and run this again.' }
      }
      Copy-Item -LiteralPath (Join-Path $own 'starter\robin.exe') -Destination $exe
      Remove-Item -LiteralPath "$exe.old" -Force -ErrorAction SilentlyContinue
    }
    $current = Join-Path $dir 'current'
    if (Test-Path -LiteralPath $current) {
      # An empty file, after a power cut, reads as nothing at all.
      $old = "$(Get-Content -LiteralPath $current -Raw)".Trim()
      if ($old -and $old -ne $version) { Set-Content -LiteralPath (Join-Path $dir 'previous') -Value $old -Encoding ASCII -NoNewline }
    }
    Set-Content -LiteralPath $current -Value $version -Encoding ASCII -NoNewline
    Remove-Item -LiteralPath (Join-Path $dir 'next') -Force -ErrorAction SilentlyContinue
  } finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }

  $exe = Join-Path $dir 'robin.exe'
  $got = & $exe --version
  if ("$got".Trim() -ne $version) { throw "robin.exe was installed but answered '$got' instead of $version." }

  Write-Host "RobinCLI $version is installed in $dir."
  if ($env:ROBINCODE_NO_MODIFY_PATH) { Write-Host "PATH was left alone; run it as $exe" }
  else {
    # Another key only for the tests of this script.
    $key = if ($env:ROBINCODE_ENV_KEY) { $env:ROBINCODE_ENV_KEY } else { 'HKCU:\Environment' }
    if (Add-UserPath $dir $key) { Write-Host 'Added that folder to your PATH. Other terminals that are already open need restarting.' }
    if (-not (@($env:Path -split ';') -contains $dir)) { $env:Path = "$env:Path;$dir" }
    # Ours stands at the end of the PATH, so another program called robin that was there before still comes first.
    $word = 'robin'
    $first = Get-Command robin -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($first -and $first.Source -ine $exe) {
      $word = 'robincode'
      $second = Get-Command robincode -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($second -and $second.Source -ine (Join-Path $dir 'robincode.exe')) {
        # npm's package has both names.
        $word = $exe
        Write-Host "``robin`` and ``robincode`` open another program on this computer. Open this one with $exe"
        Write-Host 'If the other is RobinCLI from npm, this removes it: npm uninstall -g heyrobin'
      }
      else { Write-Host '`robin` opens another program on this computer. Type `robincode` for this one.' }
    }
    Write-Host "Next: $word"
  }
}
