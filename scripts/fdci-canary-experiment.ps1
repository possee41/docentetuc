param([switch] $Recover, [switch] $Resume, [string] $VerifyCleanupVersionId, [string] $CleanupVersionId)
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$nodeScript = Join-Path $PSScriptRoot 'fdci-canary-experiment.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$secretPath = Join-Path $repoRoot '.wrangler/fdci-canary-diagnostic-secret.dpapi'
$tokenPtr = [IntPtr]::Zero
$secretPtr = [IntPtr]::Zero
$process = $null
try {
  $hasCleanupVerification = -not [string]::IsNullOrWhiteSpace($VerifyCleanupVersionId)
  $hasCleanupRecovery = -not [string]::IsNullOrWhiteSpace($CleanupVersionId)
  $selectedModes = [int]$Recover + [int]$Resume + [int]$hasCleanupVerification
  if ($selectedModes -gt 1) { throw 'Choose only one of -Recover, -Resume or -VerifyCleanupVersionId.' }
  if ($hasCleanupRecovery -and -not $Recover) { throw '-CleanupVersionId is valid only with -Recover.' }
  if ($hasCleanupRecovery -and $CleanupVersionId -notmatch '^[a-fA-F0-9-]{36}$') { throw 'Cleanup version ID must be a UUID.' }
  $tokenSecure = Read-Host 'Cloudflare API read token' -AsSecureString
  $tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
  if (-not (Test-Path -LiteralPath $secretPath -PathType Leaf)) { throw 'Encrypted local Canary diagnostic secret is missing.' }
  try { $secretSecure = Get-Content -LiteralPath $secretPath -Raw | ConvertTo-SecureString }
  catch { throw 'Encrypted diagnostic secret cannot be recovered by this Windows user.' }
  $secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
  $canarySecret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)

  function Invoke-Experiment([hashtable] $Payload) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $node
    $start.Arguments = '"' + $nodeScript + '"'
    $start.WorkingDirectory = $repoRoot
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $script:process = New-Object System.Diagnostics.Process
    $script:process.StartInfo = $start
    [void] $script:process.Start()
    $json = ConvertTo-Json -InputObject $Payload -Compress -Depth 30
    $encoding = [System.Text.UTF8Encoding]::new($false)
    $bytes = $encoding.GetBytes($json + [Environment]::NewLine)
    $stream = $script:process.StandardInput.BaseStream
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    [Array]::Clear($bytes, 0, $bytes.Length)
    $stream.Dispose()
    $stdout = $script:process.StandardOutput.ReadToEnd()
    $stderr = $script:process.StandardError.ReadToEnd()
    $script:process.WaitForExit()
    if ($script:process.ExitCode -ne 0) { throw (($stderr -replace 'Bearer\s+\S+', 'Bearer [REDACTED]').Trim()) }
    try { return ($stdout | ConvertFrom-Json -ErrorAction Stop) }
    catch { throw 'Experiment returned invalid JSON; inspect its persisted local state before continuing.' }
  }

  if (-not [string]::IsNullOrWhiteSpace($VerifyCleanupVersionId)) {
    if ($VerifyCleanupVersionId -notmatch '^[a-fA-F0-9-]{36}$') { throw 'Cleanup version ID must be a UUID.' }
    $candidate = Invoke-Experiment @{ mode='verify-cleanup-candidate'; token=$token; canarySecret=$canarySecret;
      cleanupVersionId=$VerifyCleanupVersionId }
    if ($candidate.status -ne 'CLEANUP_VERSION_READY' -or $candidate.noWrites -ne $true) {
      throw 'Cleanup version did not pass read-only validation; no state or Cloudflare resources were changed.'
    }
    $candidate | ConvertTo-Json -Depth 30
    exit 0
  }

  if ($Recover) {
    $recoveryInput = @{ mode='recover'; token=$token; canarySecret=$canarySecret }
    if ($hasCleanupRecovery) { $recoveryInput.cleanupVersionId = $CleanupVersionId }
    $recovery = Invoke-Experiment $recoveryInput
    $recovery | ConvertTo-Json -Depth 20
    exit 0
  }

  if ($Resume) {
    Write-Host 'Resume conserva el estado PREPARED y su respaldo existentes; no reinicia la preparación.'
    Write-Host 'Introducir saldos actuales del panel Cloudflare con timestamp UTC. No completar datos ausentes con cero.'
    $panelRaw = Read-Host 'Panel JSON with capture timestamp UTC and current quota balances; before 2026-12-01T00:00Z use observabilityEventsRemaining, from that instant use observabilityBytesRemaining. Include only the applicable field.'
    try { $panel = $panelRaw | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'Panel JSON inválido; no se realizarán escrituras.' }
    $panel | Add-Member -NotePropertyName operatorConfirmsHeadroom -NotePropertyValue $true -Force
    $validated = Invoke-Experiment @{ mode='validate-resume'; token=$token; canarySecret=$canarySecret; panelMetrics=$panel }
    if ($validated.status -ne 'AWAITING_OWNER_CONFIRMATION' -or $validated.phase -ne 'PREPARED' -or $validated.noWrites -ne $true) {
      throw 'Persisted PREPARED state did not pass resume verification; no writes were authorized.'
    }
    Write-Host ''
    Write-Host 'Estado PREPARED y respaldo preservados y verificados.'
    Write-Host "Backup: $($validated.backup.path) | SHA-256 $($validated.backup.sha256)"
    Write-Host "Baseline: $($validated.baseline.publicationCount) publicaciones | $($validated.baseline.publicationHash)"
    Write-Host "Versión cerrada activa: $($validated.preflightTimestamp); cuotas API $($validated.quotaTimestamp)."
    $phrase = Read-Host 'Para permitir las escrituras Canary, escriba exactamente: AUTORIZAR ENSAYO FDCI CANARY'
    if ($phrase -cne 'AUTORIZAR ENSAYO FDCI CANARY') { Write-Host 'Sin frase exacta: estado y respaldo conservados; no se realizaron escrituras.'; exit 3 }
    $result = Invoke-Experiment @{ mode='execute'; token=$token; canarySecret=$canarySecret;
      confirmation=$phrase; panelMetrics=$panel }
    if ($result.status -ne 'AWAITING_PANEL_METRICS') { $result | ConvertTo-Json -Depth 20; exit 0 }
    Write-Host ($result | ConvertTo-Json -Depth 20)
    $measurementRaw = Read-Host 'Invocation Logs/trace JSON: timestamp y measurements [cold/hot con rayId, versionId, http, workerCpuMs, durableObjectCpuMs, d1Queries, tracesVerified]'
    try { $measurements = $measurementRaw | ConvertFrom-Json -ErrorAction Stop }
    catch { $measurements = @{ timestamp='invalid'; measurements=@() } }
    $final = Invoke-Experiment @{ mode='finalize'; token=$token; canarySecret=$canarySecret; panelMetrics=$measurements }
    $final | ConvertTo-Json -Depth 30
    if ($final.status -ne 'PASS') { exit 2 }
    exit 0
  }

  $prepared = Invoke-Experiment @{ mode='prepare'; token=$token; canarySecret=$canarySecret }
  if ($prepared.status -ne 'AWAITING_OWNER_CONFIRMATION') { throw 'Preflight/export did not reach the owner confirmation checkpoint.' }
  Write-Host ''
  Write-Host 'Recursos: Worker docentetuc-web-juntas-canary-1-2; D1 0979f2c2-0e96-4b5c-811b-adcccc2dbd6d; namespace DO fd5a575222df418ca357f59e87ab3183.'
  Write-Host "Backup verificado: $($prepared.backup.path) | $($prepared.backup.bytes) bytes | SHA-256 $($prepared.backup.sha256)"
  Write-Host "Baseline: $($prepared.baseline.publicationCount) publicaciones | $($prepared.baseline.publicationHash)"
  Write-Host "Rollback disponible: $($prepared.rollbackVersionId)"
  Write-Host "Presupuesto (estimado): $($prepared.budget | ConvertTo-Json -Compress -Depth 8)"
  Write-Host "Preflight $($prepared.preflightTimestamp); cuotas API $($prepared.quotaTimestamp)."
  Write-Host 'Introducir saldos restantes del panel Cloudflare con su timestamp UTC. No completar datos ausentes con cero.'
  $panelRaw = Read-Host 'Panel JSON with capture timestamp UTC and current quota balances; before 2026-12-01T00:00Z use observabilityEventsRemaining, from that instant use observabilityBytesRemaining. Include only the applicable field.'
  try { $panel = $panelRaw | ConvertFrom-Json -ErrorAction Stop }
  catch { throw 'Panel JSON inválido; no se realizarán escrituras.' }
  $panel | Add-Member -NotePropertyName operatorConfirmsHeadroom -NotePropertyValue $true -Force
  $phrase = Read-Host 'Para permitir las escrituras Canary, escriba exactamente: AUTORIZAR ENSAYO FDCI CANARY'
  if ($phrase -cne 'AUTORIZAR ENSAYO FDCI CANARY') { Write-Host 'Sin frase exacta: sesión terminada sin escrituras remotas.'; exit 3 }

  $result = Invoke-Experiment @{ mode='execute'; token=$token; canarySecret=$canarySecret;
    confirmation=$phrase; panelMetrics=$panel }
  if ($result.status -ne 'AWAITING_PANEL_METRICS') {
    $result | ConvertTo-Json -Depth 20
    exit 0
  }
  Write-Host ($result | ConvertTo-Json -Depth 20)
  $measurementRaw = Read-Host 'Invocation Logs/trace JSON: timestamp y measurements [cold/hot con rayId, versionId, http, workerCpuMs, durableObjectCpuMs, d1Queries, tracesVerified]'
  try { $measurements = $measurementRaw | ConvertFrom-Json -ErrorAction Stop }
  catch { $measurements = @{ timestamp='invalid'; measurements=@() } }
  $final = Invoke-Experiment @{ mode='finalize'; token=$token; canarySecret=$canarySecret; panelMetrics=$measurements }
  $final | ConvertTo-Json -Depth 30
  if ($final.status -ne 'PASS') { exit 2 }
}
catch {
  Write-Error ('FDCI supervised session stopped safely: ' + ($_.Exception.Message -replace 'Bearer\s+\S+', 'Bearer [REDACTED]'))
  exit 2
}
finally {
  if ($tokenPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr) }
  if ($secretPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr) }
  $token = $null; $canarySecret = $null; $json = $null; $panelRaw = $null; $measurementRaw = $null
  $tokenSecure = $null; $secretSecure = $null
  if ($process) { $process.Dispose() }
}
