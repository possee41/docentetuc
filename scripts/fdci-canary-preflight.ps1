param(
  [ValidateSet('Predeploy', 'Postdeploy')]
  [string] $Phase,
  [switch] $ProtocolTest
)

$ErrorActionPreference = 'Stop'
if ($ProtocolTest -and $Phase) { throw 'ProtocolTest cannot be combined with Phase.' }
if (-not $ProtocolTest -and -not $Phase) { throw 'Specify Predeploy or Postdeploy.' }
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$nodeScript = Join-Path $PSScriptRoot 'fdci-canary-preflight.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$secretPath = Join-Path $repoRoot '.wrangler/fdci-canary-diagnostic-secret.dpapi'

$tokenSecure = $null
$tokenPtr = [IntPtr]::Zero
$token = $null
$secretSecure = $null
$secretPtr = [IntPtr]::Zero
$secret = $null
$process = $null
try {
  if ($ProtocolTest) {
    $token = 'fdci-synthetic-protocol-token'
  } else {
    $tokenSecure = Read-Host 'Cloudflare API token (read only)' -AsSecureString
    $tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure)
    $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
    if ($Phase -eq 'Postdeploy') {
      if (-not (Test-Path -LiteralPath $secretPath -PathType Leaf)) {
        throw 'The encrypted local Canary diagnostic secret is missing.'
      }
      try { $secretSecure = Get-Content -LiteralPath $secretPath -Raw | ConvertTo-SecureString }
      catch { throw 'The encrypted local Canary diagnostic secret could not be recovered for this Windows user.' }
      $secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
      $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)
      if ([string]::IsNullOrEmpty($secret)) { throw 'The encrypted local Canary diagnostic secret is empty.' }
    }
  }

  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $node
  $start.Arguments = '"' + $nodeScript + '"' + $(if ($ProtocolTest) { ' --protocol-self-test' } else { '' })
  $start.WorkingDirectory = $repoRoot
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $start
  [void]$process.Start()
  $payload = if ($ProtocolTest) { @{ phase = 'protocol-test'; token = $token } }
    else { @{ phase = $Phase.ToLowerInvariant(); token = $token } }
  if ($Phase -eq 'Postdeploy') { $payload.canarySecret = $secret }
  $json = ConvertTo-Json -InputObject $payload -Compress
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  $inputBytes = $utf8NoBom.GetBytes($json + [Environment]::NewLine)
  $inputStream = $process.StandardInput.BaseStream
  $inputStream.Write($inputBytes, 0, $inputBytes.Length)
  $inputStream.Flush()
  [Array]::Clear($inputBytes, 0, $inputBytes.Length)
  $inputStream.Dispose()
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $stdout = $stdoutTask.Result
  $stderr = $stderrTask.Result
  if ($ProtocolTest) {
    if ($process.ExitCode -ne 0 -or $stdout.Trim() -ne '{"protocol":"ok"}') {
      throw 'PowerShell-to-Node protocol self-test failed.'
    }
    Write-Output 'PowerShell 5.1 to Node UTF-8 stdin protocol passed; no network transport was enabled.'
  } else {
    if ($stdout) { Write-Output $stdout }
    if ($stderr) { [Console]::Error.WriteLine($stderr) }
    if ($process.ExitCode -ne 0) { exit $process.ExitCode }
  }
}
finally {
  if ($tokenPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr) }
  if ($secretPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr) }
  $token = $null
  $secret = $null
  $json = $null
  if ($inputBytes) { [Array]::Clear($inputBytes, 0, $inputBytes.Length) }
  $stdout = $null
  $stderr = $null
  $tokenSecure = $null
  $secretSecure = $null
  if ($process) { $process.Dispose() }
}
