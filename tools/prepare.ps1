# Fetch every third-party piece the APK bundles, then pack them into the
# Android project. Windows version: needs curl.exe, node/npm and Python 3
# (Python is only used to unpack the .tar.xz Node.js archive).
#
#   .\tools\prepare.ps1
#   $env:GH="https://ghproxy.net"; $env:NPM_REGISTRY="https://registry.npmmirror.com"; .\tools\prepare.ps1

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Cache = Join-Path $Root "tools\cache"
$Work = Join-Path $Root "tools\.work"

$NodeVersion = if ($env:NODE_VERSION) { $env:NODE_VERSION } else { "24.22.1" }
$UnkernelVersion = if ($env:UNKERNEL_VERSION) { $env:UNKERNEL_VERSION } else { "0.3.0-261202-b033dc7" }
$XtermVersion = if ($env:XTERM_VERSION) { $env:XTERM_VERSION } else { "4.19.0" }
$XtermFitVersion = if ($env:XTERM_FIT_VERSION) { $env:XTERM_FIT_VERSION } else { "0.5.0" }
$Gh = if ($env:GH) { $env:GH } else { "https://github.com" }
$Registry = if ($env:NPM_REGISTRY) { $env:NPM_REGISTRY } else { "https://registry.npmjs.org" }
$DebianSha256 = "3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450"

$NodeUrl = "$Gh/lanyi233/node-android-build/releases/download/node-android-arm64-24/node-android-arm64-$NodeVersion.tar.xz"
$ReleaseUrl = "$Gh/pithings/unkernel/releases/download/v$UnkernelVersion"

New-Item -ItemType Directory -Force -Path "$Cache\vendor", $Work | Out-Null
Push-Location $Work
try {
    if (!(Test-Path "$Cache\libnode.so")) {
        Write-Host "== node $NodeVersion (arm64)"
        curl.exe -fL --ssl-no-revoke --retry 3 -o node.tar.xz $NodeUrl
        python "$Root\tools\untar_xz.py" node.tar.xz "nodejs-v$NodeVersion-android-arm64/bin/node" $Work
        Copy-Item "node" "$Cache\libnode.so" -Force
    }

    if (!(Test-Path "$Cache\unkernel\dist\cli.mjs")) {
        Write-Host "== unkernel $UnkernelVersion"
        npm pack --silent --registry $Registry "unkernel@$UnkernelVersion" | Out-Null
        if (Test-Path "$Cache\unkernel") { Remove-Item "$Cache\unkernel" -Recurse -Force }
        if (Test-Path package) { Remove-Item package -Recurse -Force }
        tar -xzf (Get-ChildItem unkernel-*.tgz | Select-Object -First 1).FullName
        Move-Item package "$Cache\unkernel"
    }

    if (!(Test-Path "$Cache\debian.erofs")) {
        Write-Host "== debian image"
        curl.exe -fL --ssl-no-revoke --retry 3 -o "$Cache\debian.erofs" "$ReleaseUrl/debian.erofs"
        $hash = (Get-FileHash "$Cache\debian.erofs" -Algorithm SHA256).Hash.ToLower()
        if ($hash -ne $DebianSha256) { throw "debian.erofs checksum mismatch: $hash" }
    }

    if (!(Test-Path "$Cache\vendor\xterm.js")) {
        Write-Host "== xterm $XtermVersion"
        if (Test-Path xterm) { Remove-Item xterm -Recurse -Force }
        New-Item -ItemType Directory -Force -Path "xterm\fit" | Out-Null
        Push-Location xterm
        npm pack --silent --registry $Registry "xterm@$XtermVersion" "xterm-addon-fit@$XtermFitVersion" | Out-Null
        Pop-Location
        tar -xzf (Get-ChildItem "xterm\xterm-*.tgz" | Select-Object -First 1).FullName -C xterm
        tar -xzf (Get-ChildItem "xterm\xterm-addon-fit-*.tgz" | Select-Object -First 1).FullName -C "xterm\fit"
        Copy-Item "xterm\package\lib\xterm.js", "xterm\package\css\xterm.css" "$Cache\vendor\" -Force
        Copy-Item "xterm\fit\package\lib\addon-fit.js" "$Cache\vendor\" -Force
    }

    node "$Root\tools\pack.mjs"
    Write-Host "== done: app/src/main/assets/node and app/src/main/jniLibs/arm64-v8a"
} finally {
    Pop-Location
}
