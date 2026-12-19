$ErrorActionPreference = 'Stop'
$packageRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$parentRoot = Split-Path -Parent $packageRoot
$parentManifest = Join-Path $parentRoot '.agents/plugins/marketplace.json'
$marketplaceRoot = $packageRoot

if (Test-Path -LiteralPath $parentManifest) {
    $manifest = Get-Content -LiteralPath $parentManifest -Raw | ConvertFrom-Json
    $plugin = $manifest.plugins | Where-Object { $_.name -eq 'codex-remote-ssh' } | Select-Object -First 1
    if ($manifest.name -eq 'codex-remote-ssh-local' -and $plugin.source.source -eq 'local') {
        $sourcePath = Join-Path $parentRoot $plugin.source.path
        if ((Test-Path -LiteralPath $sourcePath) -and (Resolve-Path -LiteralPath $sourcePath).Path -eq $packageRoot) {
            $marketplaceRoot = $parentRoot
        }
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $marketplaceRoot '.agents/plugins/marketplace.json'))) {
    throw 'The Remote SSH marketplace manifest is missing from this package.'
}
if (-not (Get-Command codex -ErrorAction SilentlyContinue)) { throw 'Codex CLI is required.' }
if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { throw 'Windows OpenSSH Client is required.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'Node.js and npm are required.' }

Push-Location $packageRoot
try {
    npm ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the Remote SSH plugin dependencies.' }
} finally { Pop-Location }

codex plugin marketplace add $marketplaceRoot --json
if ($LASTEXITCODE -ne 0) { throw 'Codex could not add the local Remote SSH marketplace.' }
codex plugin add 'codex-remote-ssh@codex-remote-ssh-local' --json
if ($LASTEXITCODE -ne 0) { throw 'Codex could not install the Remote SSH plugin.' }
Write-Output 'Remote SSH is installed. Reload Codex to load its MCP server and skill.'
