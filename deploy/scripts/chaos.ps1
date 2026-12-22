<#
.SYNOPSIS
  Game day switches (architecture.md section 8, plan 8.1): list, enable and disable the chaos faults of
  one service through /internal/chaos on its internal port. chaos.sh is the same for Linux and WSL.

.DESCRIPTION
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 [-Service api|payment-mock|web] [-Url URL] list
  ... chaos.ps1 [-Service ...] enable <fault>=<value> [<fault>=<value> ...]
  ... chaos.ps1 [-Service ...] disable [<fault> ...]     (no fault: every fault off)

  Examples (GD-2, then the end of the game day):
    ... chaos.ps1 -Service payment-mock enable payment_latency_ms=8000 payment_error_rate=0.3
    ... chaos.ps1 -Service payment-mock disable

  The token comes from the environment variable CHAOS_TOKEN only and is never printed. The service
  must run with CHAOS_ENABLED=true outside production; otherwise the endpoint answers 404.

  Local: the internal ports of architecture.md 3.4 (api 9402, payment-mock 9404, web 9401), or -Url
  (or $env:CHAOS_URL) for other ports, e.g. -Url http://127.0.0.1:9802 for the dev-worker ports.
  Staging: forward the internal port through SSM in another window (AWS CLI v2 and the Session
  Manager plugin, after `aws login`), see the header of chaos.sh for the commands, then
    -Url http://127.0.0.1:19402
  Only loopback URLs are accepted: the token never travels in plain HTTP to another machine.
  Prints the JSON answer of the endpoint (fault values, never the token).
#>
[CmdletBinding()]
param(
  [ValidateSet('api', 'payment-mock', 'web')]
  [string]$Service = 'api',
  [string]$Url = $env:CHAOS_URL,
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('list', 'enable', 'disable')]
  [string]$Action,
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
  [string[]]$Faults = @()
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Stop-Chaos([string]$Message) {
  [Console]::Error.WriteLine("chaos: $Message")
  exit 1
}

$ports = @{ 'api' = 9402; 'payment-mock' = 9404; 'web' = 9401 }
if ([string]::IsNullOrEmpty($Url)) { $Url = "http://127.0.0.1:$($ports[$Service])" }
$Url = $Url.TrimEnd('/')
if ($Url -notmatch '^http://(127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$') {
  Stop-Chaos "only a loopback URL such as http://127.0.0.1:9402 is accepted (got $Url)"
}
$token = $env:CHAOS_TOKEN
if ([string]::IsNullOrEmpty($token)) { Stop-Chaos 'CHAOS_TOKEN is not set (see the help of this script)' }

$faultName = '^[a-z][a-z0-9_]{0,63}$'
$number = '^-?[0-9]+(\.[0-9]+)?$'

# One request to the endpoint. Windows PowerShell 5.1 throws on non-2xx answers: read the status there.
function Invoke-Chaos([string]$Method, [string]$Body) {
  $request = @{
    Uri             = "$Url/internal/chaos"
    Method          = $Method
    Headers         = @{ Authorization = "Bearer $token" }
    TimeoutSec      = 10
    UseBasicParsing = $true
  }
  if ($Body) {
    $request.ContentType = 'application/json'
    $request.Body = $Body
  }
  try {
    $answer = Invoke-WebRequest @request
    Write-Output $answer.Content
  } catch [System.Net.WebException] {
    $response = $_.Exception.Response
    if ($null -eq $response) {
      Stop-Chaos "cannot reach $Url (is the service running, or the SSM port forwarding open?)"
    }
    $status = [int]$response.StatusCode
    switch ($status) {
      401 { Stop-Chaos '401: CHAOS_TOKEN is not the token of this service' }
      404 { Stop-Chaos '404: chaos is disabled on this service (CHAOS_ENABLED=true, APP_ENV not production)' }
      default {
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        Stop-Chaos "${status}: $($reader.ReadToEnd())"
      }
    }
  }
}

switch ($Action) {
  'list' {
    if ($Faults.Count -gt 0) { Stop-Chaos 'list takes no fault' }
    Invoke-Chaos 'GET' ''
  }
  'enable' {
    if ($Faults.Count -eq 0) { Stop-Chaos 'enable needs at least one <fault>=<value>' }
    $pairs = foreach ($pair in $Faults) {
      $name, $value = $pair -split '=', 2
      if ($null -eq $value -or $name -notmatch $faultName -or $value -notmatch $number) {
        Stop-Chaos "expected <fault>=<number>, got $pair"
      }
      '"{0}":{1}' -f $name, $value
    }
    Invoke-Chaos 'PUT' ('{' + ($pairs -join ',') + '}')
  }
  'disable' {
    if ($Faults.Count -eq 0) {
      Invoke-Chaos 'DELETE' ''
    } else {
      # Every fault of the services is off at 0 (FaultDefinition.off, apps/*/src).
      $pairs = foreach ($name in $Faults) {
        if ($name -notmatch $faultName) { Stop-Chaos "invalid fault name $name" }
        '"{0}":0' -f $name
      }
      Invoke-Chaos 'PUT' ('{' + ($pairs -join ',') + '}')
    }
  }
}
