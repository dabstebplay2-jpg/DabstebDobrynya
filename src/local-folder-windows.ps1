param([switch]$Pick)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

if ($Pick) {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = 'Выберите папку проекта для подключения к Dabi'
    $dialog.ShowNewFolderButton = $false
    try {
        if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {
            [Console]::WriteLine((ConvertTo-Json -InputObject $dialog.SelectedPath -Compress))
        } else {
            [Console]::WriteLine('null')
        }
    } finally { $dialog.Dispose() }
    exit
}

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class DabiFolderPath {
    private const uint ReadAttributes = 0x80, ShareRead = 1, OpenExisting = 3;
    private const uint DirectoryAccess = 0x02000000, OpenReparsePoint = 0x00200000, ReparsePoint = 0x400;
    private const int AttributeTagInfo = 9;

    [StructLayout(LayoutKind.Sequential)]
    private struct AttributeTag { public uint Attributes, Tag; }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int infoClass,
        out AttributeTag info, uint size);

    public static SafeFileHandle Hold(string path) {
        // Open the entry itself, including directory entries, and deny write/delete sharing.
        var handle = CreateFileW(path, ReadAttributes, ShareRead, IntPtr.Zero, OpenExisting,
            DirectoryAccess | OpenReparsePoint, IntPtr.Zero);
        AttributeTag info;
        if (handle.IsInvalid || !GetFileInformationByHandleEx(handle, AttributeTagInfo, out info, 8)
            || (info.Attributes & ReparsePoint) != 0) {
            handle.Dispose();
            throw new IOException("Ineligible file system entry");
        }
        return handle;
    }
}
'@

$held = [Collections.Generic.List[IDisposable]]::new()
function Release-Paths {
    for ($i = $held.Count - 1; $i -ge 0; $i--) { $held[$i].Dispose() }
    $held.Clear()
}

try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        try {
            $request = ConvertFrom-Json -InputObject $line
            if ($request.action -eq 'filter') {
                $names = @(
                    foreach ($path in $request.paths) {
                        try {
                            if (0 -eq ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) {
                                $path
                            }
                        } catch {}
                    }
                )
                [Console]::WriteLine((ConvertTo-Json -InputObject $names -Compress))
                continue
            }
            Release-Paths
            if ($request.action -eq 'hold') {
                foreach ($path in $request.paths) { $held.Add([DabiFolderPath]::Hold($path)) }
            }
            [Console]::WriteLine('true')
        } catch {
            Release-Paths
            [Console]::WriteLine('false')
        }
    }
} finally { Release-Paths }
