param([string]$Artifact = "dist/Folio-x64.exe")

$ErrorActionPreference = "Stop"
$folder = Join-Path ([IO.Path]::GetTempPath()) ("folio cache check " + [guid]::NewGuid())
$localAppData = $env:LOCALAPPDATA
$launcher = $null

function Stop-Folio {
    Get-Process -Name Folio -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase) } |
        Stop-Process -Force -ErrorAction SilentlyContinue
}

function Start-Portable {
    $script:launcher = Start-Process -FilePath (Join-Path $folder "Folio-x64.exe") -PassThru
    if (!$launcher.WaitForExit(120000)) {
        $launcher.Kill()
        throw "Folio launcher timed out."
    }
    if ($launcher.ExitCode -ne 0) {
        throw "Folio launcher exited with code $($launcher.ExitCode)."
    }
}

try {
    New-Item -ItemType Directory -Path $folder | Out-Null
    Copy-Item -LiteralPath $Artifact -Destination (Join-Path $folder "Folio-x64.exe")
    $env:LOCALAPPDATA = Join-Path $folder "LocalAppData"
    $runtime = Join-Path $folder "Folio-runtime"
    Start-Portable
    $cache = @(Get-ChildItem -LiteralPath $runtime -Directory)
    if ($cache.Count -ne 1) { throw "Expected one prepared runtime directory." }
    $marker = Join-Path $cache[0].FullName ".ready"
    if (!(Test-Path -LiteralPath (Join-Path $cache[0].FullName "resources/app.asar"))) {
        throw "Runtime payload is incomplete."
    }

    $original = [datetime]::new(2020, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    [IO.File]::SetLastWriteTimeUtc($marker, $original)
    Start-Portable
    if ([IO.File]::GetLastWriteTimeUtc($marker) -ne $original) {
        throw "The second launch rebuilt the ready runtime."
    }
    Write-Host "Folio created a sibling runtime and reused it on the second launch."
}
finally {
    if ($launcher -and !$launcher.HasExited) { $launcher.Kill() }
    Stop-Folio
    $env:LOCALAPPDATA = $localAppData
    if (Test-Path -LiteralPath $folder) {
        Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
    }
}
