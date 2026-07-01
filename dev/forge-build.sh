#!/usr/bin/env bash
# Forge IDE Build Wrapper
# Sets up PATH and environment, then runs the VSCodium dev build

export NVM_DIR="/c/Users/codez/AppData/Local/nvm"
export PATH="$NVM_DIR/v22.22.1:/c/Users/codez/AppData/Local/Programs/Python/Python311:/c/Users/codez/AppData/Local/Microsoft/WinGet/Packages/jqlang.jq_Microsoft.Winget.Source_8wekyb3d8bbwe:/c/Program Files/7-Zip:/c/Program Files/Git/bin:/usr/bin:/bin:$PATH"

# Verify tools
echo "=== Build Environment ==="
echo "Node: $(node --version 2>&1)"
echo "npm: $(npm --version 2>&1)"
echo "Python: $(python --version 2>&1)"
echo "jq: $(jq --version 2>&1)"
echo "Rust: $(rustc --version 2>&1)"
echo ""

# Set Forge environment
export APP_NAME="Forge"
export BINARY_NAME="forge"
export ASSETS_REPOSITORY="attniqlabs/forge"
export GH_REPO_PATH="attniqlabs/forge"
export ORG_NAME="attniqlabs"
export VSCODE_SKIP_NODE_VERSION_CHECK="yes"

# Run the dev build
echo "Starting Forge IDE build..."
echo "This will take 30-60 minutes..."
echo ""

cd "$(dirname "$0")/.."
./dev/build.sh
