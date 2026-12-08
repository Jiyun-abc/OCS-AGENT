param([Parameter(Mandatory = $true)][string]$Python)

$ErrorActionPreference = 'Stop'
$probe = Start-Process -FilePath $Python -ArgumentList '-I -B -c "import av, ctranslate2, onnxruntime"' -Wait -PassThru -WindowStyle Hidden
if ($probe.ExitCode -eq 0) { exit 0 }

$redist = Join-Path $PSScriptRoot 'vc_redist.x64.exe'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing 'https://aka.ms/vc14/vc_redist.x64.exe' -OutFile $redist -TimeoutSec 120
    $signature = Get-AuthenticodeSignature -LiteralPath $redist
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
        throw 'Microsoft Visual C++ Redistributable signature verification failed.'
    }
    $setup = Start-Process -FilePath $redist -ArgumentList '/install', '/passive', '/norestart' -Wait -PassThru
    if ($setup.ExitCode -eq 3010) { exit 0 }
    $probe = Start-Process -FilePath $Python -ArgumentList '-I -B -c "import av, ctranslate2, onnxruntime"' -Wait -PassThru -WindowStyle Hidden
    exit $probe.ExitCode
}
finally {
    Remove-Item -LiteralPath $redist -Force -ErrorAction SilentlyContinue
}
