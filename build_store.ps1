# Builds the Microsoft Store package from the standalone ZIP. Run build_exe.ps1, npm run build and
# build_standalone.py first. Uses the packaging component of Windows, so no Windows SDK is needed.
# The package is not signed: Microsoft signs it when it is published.
#
# For a submission, pass the values shown in Partner Center under Product management > Product identity.
# Without them it makes a test package.
param(
    [string]$Identity = 'VerrieraNotes.Test',
    [string]$Publisher = 'CN=Verriera Notes Test',
    [string]$PublisherName = 'Verriera Notes contributors',
    [string]$DisplayName = 'Verriera Notes'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$zip = Join-Path $root 'Verriera-Notes-Standalone-Windows-x64.zip'
$stage = Join-Path $root 'release\store-stage'
$out = Join-Path $root 'Verriera-Notes-Store-x64.msix'

if (-not (Test-Path -LiteralPath $zip)) { throw 'Standalone ZIP missing. Run build_standalone.py first.' }
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)

# The Store edition's folder is read-only, so it comes without the voice add-on that installs itself there.
$files = Join-Path $stage 'Files'
foreach ($name in 'Add Voice Recognition.cmd', 'install_voice.py', 'requirements-voice.txt', 'requirements-voice-gpu.txt') {
    Remove-Item -LiteralPath (Join-Path $files $name)
}
$utf8 = New-Object System.Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $files 'python\python314._pth'), "python314.zip`n.`npackages`n", $utf8)
[IO.File]::WriteAllText((Join-Path $files 'store-edition'), "Microsoft Store edition`n", $utf8)

Add-Type -AssemblyName System.Drawing
$assets = Join-Path $stage 'Assets'
New-Item -ItemType Directory -Path $assets | Out-Null
$icon = [Drawing.Image]::FromFile((Join-Path $root 'app\public\icon-512.png'))
foreach ($logo in @('StoreLogo', 50), @('Square44x44Logo', 44), @('Square150x150Logo', 150)) {
    $bmp = New-Object Drawing.Bitmap $logo[1], $logo[1]
    $g = [Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.DrawImage($icon, 0, 0, $logo[1], $logo[1])
    $g.Dispose()
    $bmp.Save((Join-Path $assets ($logo[0] + '.png')), [Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}
$icon.Dispose()

$version = (Get-Item -LiteralPath (Join-Path $stage 'Verriera Notes.exe')).VersionInfo.FileVersion
$manifest = [IO.File]::ReadAllText((Join-Path $root 'store\AppxManifest.xml'))
$values = @{ IDENTITY = $Identity; PUBLISHER = $Publisher; PUBLISHER_NAME = $PublisherName; DISPLAY_NAME = $DisplayName; VERSION = $version }
foreach ($key in $values.Keys) { $manifest = $manifest.Replace("{$key}", [Security.SecurityElement]::Escape($values[$key])) }
$manifestPath = Join-Path $stage 'AppxManifest.xml'
[IO.File]::WriteAllText($manifestPath, $manifest, $utf8)

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class StorePackage
{
    [ComImport, Guid("5842a140-ff9f-4166-8f5c-62f5b7b0c781")] class AppxFactory { }

    [StructLayout(LayoutKind.Sequential)] struct Settings
    {
        [MarshalAs(UnmanagedType.Bool)] public bool ForceZip32;
        [MarshalAs(UnmanagedType.IUnknown)] public object HashMethod;
    }

    [ComImport, Guid("beb94909-e451-438b-b5a7-d79e767b75d8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAppxFactory { IAppxPackageWriter CreatePackageWriter(IStream output, ref Settings settings); }

    [ComImport, Guid("9099e33b-246f-41e4-881a-008eb613f858"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAppxPackageWriter
    {
        void AddPayloadFile([MarshalAs(UnmanagedType.LPWStr)] string name, [MarshalAs(UnmanagedType.LPWStr)] string contentType, int compression, IStream input);
        void Close(IStream manifest);
    }

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateStreamOnFileEx(string file, uint mode, uint attributes, bool create, IStream template, out IStream stream);

    [DllImport("urlmon.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void CreateUri(string uri, uint flags, IntPtr reserved, [MarshalAs(UnmanagedType.IUnknown)] out object result);

    static IStream Open(string path, bool write)
    {
        IStream stream;
        SHCreateStreamOnFileEx(path, write ? 0x1011u : 0x20u, 0x80, write, null, out stream);
        return stream;
    }

    public static int Build(string folder, string output)
    {
        object hash;
        CreateUri("http://www.w3.org/2001/04/xmlenc#sha256", 1, IntPtr.Zero, out hash);
        Settings settings = new Settings { ForceZip32 = true, HashMethod = hash };
        IStream target = Open(output, true);
        IAppxPackageWriter writer = ((IAppxFactory)new AppxFactory()).CreatePackageWriter(target, ref settings);
        int count = 0;
        string[] files = Directory.GetFiles(folder, "*", SearchOption.AllDirectories);
        Array.Sort(files, StringComparer.OrdinalIgnoreCase);
        foreach (string file in files)
        {
            string name = file.Substring(folder.Length).TrimStart('\\');
            if (string.Equals(name, "AppxManifest.xml", StringComparison.OrdinalIgnoreCase)) continue;
            IStream input = Open(file, false);
            writer.AddPayloadFile(name, ContentType(name), 1, input);
            Marshal.ReleaseComObject(input);
            count++;
        }
        IStream manifest = Open(Path.Combine(folder, "AppxManifest.xml"), false);
        writer.Close(manifest);
        Marshal.ReleaseComObject(manifest);
        Marshal.ReleaseComObject(writer);
        Marshal.ReleaseComObject(target);
        return count;
    }

    static string ContentType(string name)
    {
        switch (Path.GetExtension(name).ToLowerInvariant())
        {
            case ".png": return "image/png";
            case ".html": return "text/html";
            case ".css": return "text/css";
            case ".js": return "text/javascript";
            case ".exe": case ".dll": case ".pyd": return "application/x-msdownload";
            default: return "application/octet-stream";
        }
    }
}
'@
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out }
$count = [StorePackage]::Build($stage, $out)
Write-Output ("Built {0} {1} ({2} files, {3:N1} MB)" -f $out, $version, $count, ((Get-Item -LiteralPath $out).Length / 1MB))
Write-Output "Unpacked copy for testing: $stage"
