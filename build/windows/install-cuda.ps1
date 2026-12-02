$ErrorActionPreference = 'Stop'
$manifest = Get-Content "$PSScriptRoot/cuda-toolkit.json" | ConvertFrom-Json
$destination = Join-Path $env:RUNNER_TEMP 'cuda-12.8.1'
New-Item -ItemType Directory -Force $destination | Out-Null
foreach ($entry in $manifest.packages.PSObject.Properties) {
    $name = $entry.Name
    $package = $entry.Value
    $archive = Join-Path $env:RUNNER_TEMP "$name.zip"
    $extract = Join-Path $env:RUNNER_TEMP "$name-extracted"
    $url = "https://developer.download.nvidia.com/compute/cuda/redist/$($package.relative_path)"
    Write-Host "Downloading $name from NVIDIA"
    Invoke-WebRequest $url -OutFile $archive -MaximumRetryCount 3
    if ((Get-FileHash $archive -Algorithm SHA256).Hash.ToLower() -ne $package.sha256) { throw "CUDA hash mismatch: $name" }
    Expand-Archive $archive -DestinationPath $extract
    $folder = Get-ChildItem $extract -Directory | Select-Object -First 1
    if (-not $folder) { throw "Missing archive root: $name" }
    Copy-Item "$($folder.FullName)/*" $destination -Recurse -Force
    if ($name -eq 'cuda_cudart') {
        $license = Get-ChildItem $folder.FullName -File | Where-Object { $_.Name -match 'LICENSE|EULA' } | Select-Object -First 1
        if (-not $license) { throw 'NVIDIA CUDA license missing' }
        Copy-Item $license.FullName "$destination/CUDA-EULA.txt"
    }
    Remove-Item $archive -Force
    Remove-Item $extract -Recurse -Force
}
"CUDA_PATH=$destination" | Out-File $env:GITHUB_ENV -Append -Encoding utf8
"$destination/bin" | Out-File $env:GITHUB_PATH -Append -Encoding utf8
& "$destination/bin/nvcc.exe" --version
if ($LASTEXITCODE -ne 0) { throw 'nvcc verification failed' }
