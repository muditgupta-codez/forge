# Forge IDE Build Script
# Prepares environment and runs the VSCodium dev build with Forge branding

$ForgeRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

# Set up PATH for build tools
$extraPaths = @(
    "C:\Users\codez\AppData\Local\Programs\Python\Python311",
    "C:\Users\codez\AppData\Local\Microsoft\WinGet\Packages\jqlang.jq_Microsoft.Winget.Source_8wekyb3d8bbwe",
    "C:\Program Files\7-Zip",
    "C:\Program Files\Git\bin"
)

$env:Path = ($extraPaths -join ';') + ';' + $env:Path

# Ensure python3 maps to Python 3.11
if (-not (Get-Command python3 -ErrorAction SilentlyContinue)) {
    # Create a function alias for python3
    $python311 = "C:\Users\codez\AppData\Local\Programs\Python\Python311\python.exe"
    Set-Item -Path function:python3 -Value { param([string[]]$args) & $python311 @args }
}

Write-Host "=== Environment ==="
Write-Host "PATH entries:" ($env:Path -split ';' | Select-Object -First 10)
Write-Host "Python:" (python --version)
Write-Host "jq:" (jq --version)
Write-Host "Node:" (node --version)
Write-Host "Rust:" (rustc --version)
Write-Host ""

# Run the VSCodium dev build in Git Bash
Write-Host "Starting Forge IDE build..."
Write-Host "This will take 30-60 minutes..."
Write-Host ""

# Set environment variables for the bash build script
$env:APP_NAME = "Forge"
$env:BINARY_NAME = "forge"
$env:ASSETS_REPOSITORY = "attniqlabs/forge"
$env:GH_REPO_PATH = "attniqlabs/forge"
$env:ORG_NAME = "attniqlabs"

& "C:\Program Files\Git\bin\bash.exe" -l ./dev/build.sh 2>&1
