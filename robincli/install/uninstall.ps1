# Removes RobinCLI from Windows. Run it in PowerShell:
#
#   irm __BASE__/uninstall.ps1 | iex
#
# It removes the program's folder, its entry in your PATH and the name Windows shows on its notices. Your settings in
# ~\.robincode stay. It does not sign you out: `heyrobin` may use the same sign-in, and nothing can tell for sure whether
# it is still here. So a person who is signed in is told how to.
# scripts/pack.mjs writes this file; the template is robincli/install/uninstall.ps1.

& {
  param([int]$FromPid = 0, [int]$ParentPid = 0)
  $ErrorActionPreference = 'Stop'
  $dir = if ($env:ROBINCODE_INSTALL_DIR) { $env:ROBINCODE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\RobinCode' }
  $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir).TrimEnd('\')
  if (-not ((Test-Path -LiteralPath (Join-Path $dir 'current')) -and (Test-Path -LiteralPath (Join-Path $dir 'versions')))) {
    Write-Host "RobinCLI is not installed in $dir."
    return
  }
  function OpenWindows {
    Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) }
  }
  $open = @(OpenWindows)
  if ($FromPid) {
    # Windows keeps the two running files open. The command can leave once we have
    # checked the folder and know which two processes to wait for.
    $launchers = @((Join-Path $dir 'robin.exe'), (Join-Path $dir 'robincode.exe'))
    $leaving = @($open | Where-Object { $_.Id -eq $FromPid -or ($_.Id -eq $ParentPid -and $launchers -contains $_.Path) })
    if ($leaving.Id -notcontains $FromPid) { throw 'Cannot find the running copy.' }
    if ($leaving.Count -ne $open.Count) { [IO.File]::WriteAllText($env:ROBINCODE_REPLY, 'busy'); return }
    foreach ($program in $leaving) { $null = $program.Handle }
    $version = [IO.File]::ReadAllText((Join-Path $dir 'current'))
    [IO.File]::WriteAllText($env:ROBINCODE_REPLY, 'ready')
    foreach ($program in $leaving) {
      if (-not $program.WaitForExit(15000)) { return }
    }
    if ($version -ne [IO.File]::ReadAllText((Join-Path $dir 'current'))) { return }
    $open = @(OpenWindows)
  }
  if ($open.Count) { throw 'Close the open RobinCLI windows and run this again.' }

  # The notices' name is removed only if it shows the icon of this folder.
  $notices = if ($env:ROBINCODE_ENV_KEY -like 'HKCU:\Software\RobinCodeTest\*') {
    Join-Path $env:ROBINCODE_ENV_KEY 'RobinCLI'
  } else { 'HKCU:\Software\Classes\AppUserModelId\RobinCode' }
  $icon = (Get-ItemProperty -LiteralPath $notices -ErrorAction SilentlyContinue).IconUri
  if ($icon -and $icon.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase)) { Remove-Item -LiteralPath $notices -Recurse -Force }

  # Only what is ours: a folder that was picked may hold other programs.
  $ours = '^(versions|current|previous|next|part-.+-[0-9a-f]{16}-\d+|\.download-\d+|(robin|robincode)\.exe(\.old)?|(current|previous|next)\.(tmp)?\d+)$'
  $inside = @(Get-ChildItem -LiteralPath $dir -Force)
  $isShared = @($inside | Where-Object { $_.Name -notmatch $ours }).Count -gt 0

  # The PATH entry first: whatever stops further down, it is not left behind for good. A shared folder keeps it.
  $key = if ($env:ROBINCODE_ENV_KEY) { $env:ROBINCODE_ENV_KEY } else { 'HKCU:\Environment' }
  if (-not $isShared) {
    $item = Get-Item -LiteralPath $key
    $current = [string]$item.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $parts = @($current -split ';' | Where-Object { $_ })
    $rest = @($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ine $dir })
    if ($rest.Count -ne $parts.Count) {
      Set-ItemProperty -LiteralPath $key -Name 'Path' -Value ($rest -join ';') -Type $item.GetValueKind('Path')
      if ($key -eq 'HKCU:\Environment') {
        [Environment]::SetEnvironmentVariable('ROBINCODE_INSTALL_PING', '1', 'User')
        [Environment]::SetEnvironmentVariable('ROBINCODE_INSTALL_PING', $null, 'User')
      }
    }
  }

  # `current` last, so that running this again finds what is left.
  $inside | Where-Object { $_.Name -match $ours -and $_.Name -ne 'current' } | ForEach-Object {
    if ([IO.Path]::GetDirectoryName($_.FullName) -ine $dir -or $_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Check the install folder.' }
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
  }
  Remove-Item -LiteralPath (Join-Path $dir 'current') -Force
  # An empty folder that a window still stands in stays, without a word.
  if (-not $isShared) { try { Remove-Item -LiteralPath $dir -Force } catch {} }
  if ($FromPid) { return }
  Write-Host 'RobinCLI is removed. Your settings are still in ~\.robincode.'
  if (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.robincode\account.json')) {
    Write-Host 'You are still signed in on this computer: `robin logout` signs out, so run it before uninstalling, or after installing again.'
  }
}
