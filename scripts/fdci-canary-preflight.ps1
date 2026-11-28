param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Predeploy', 'Postdeploy')]
  [string] $Phase
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$nodeScript = Join-Path $PSScriptRoot 'fdci-canary-preflight.mjs'
$node = (Get-Command node -ErrorAction Stop).Source

$tokenSecure = Read-Host 'Cloudflare API token (read only)' -AsSecureString
$tokenPtr = [IntPtr]::Zero
$token = $null
$secretSecure = $null
$secretPtr = [IntPtr]::Zero
$secret = $null
$process = $null
try {
  $tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
  if ($Phase -eq 'Postdeploy') {
    $secretSecure = Read-Host 'Temporary closed-Canary diagnostic secret' -AsSecureString
    $secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
    $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)
  }

  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $node
  $start.Arguments = '"' + $nodeScript + '"'
  $start.WorkingDirectory = $repoRoot
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $start
  [void]$process.Start()
  $payload = @{ phase = $Phase.ToLowerInvariant(); token = $token }
  if ($Phase -eq 'Postdeploy') { $payload.canarySecret = $secret }
  $process.StandardInput.WriteLine(($payload | ConvertTo-Json -Compress))
  $process.StandardInput.Close()
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $stdout = $stdoutTask.Result
  $stderr = $stderrTask.Result
  if ($stdout) { Write-Output $stdout }
  if ($stderr) { [Console]::Error.WriteLine($stderr) }
  if ($process.ExitCode -ne 0) { exit $process.ExitCode }
}
finally {
  if ($tokenPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr) }
  if ($secretPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr) }
  $token = $null
  $secret = $null
  $tokenSecure = $null
  $secretSecure = $null
  if ($process) { $process.Dispose() }
}
