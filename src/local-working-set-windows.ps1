param(
  [Parameter(Mandatory=$true)][int]$TargetPid,
  [Parameter(Mandatory=$true)][int]$OwnerPid,
  [Parameter(Mandatory=$true)][long]$MaximumBytes
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class DdRuntimeWorkingSet {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetProcessWorkingSetSizeEx(IntPtr process, UIntPtr minimum, UIntPtr maximum, uint flags);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetProcessWorkingSetSizeEx(IntPtr process, out UIntPtr minimum, out UIntPtr maximum, out uint flags);
}
'@

$target = [Diagnostics.Process]::GetProcessById($TargetPid)
try {
    $handle = $target.Handle
    $identity = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $TargetPid)
    if (!$identity -or $identity.ParentProcessId -ne $OwnerPid -or $target.HasExited) {
        throw 'The target is not a running child of DD.'
    }

    # HARDWS_MIN_DISABLE | HARDWS_MAX_ENABLE. Keep no private minimum beyond the Windows floor.
    $ok = [DdRuntimeWorkingSet]::SetProcessWorkingSetSizeEx($handle, [UIntPtr]::new([uint64]65536), [UIntPtr]::new([uint64]$MaximumBytes), 6)
    if (!$ok) {
        $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        throw "SetProcessWorkingSetSizeEx failed ($code)."
    }

    $min = [UIntPtr]::Zero
    $max = [UIntPtr]::Zero
    $flags = [uint32]0
    if (![DdRuntimeWorkingSet]::GetProcessWorkingSetSizeEx($handle, [ref]$min, [ref]$max, [ref]$flags) -or
        ($flags -band 4) -eq 0 -or $max.ToUInt64() -gt $MaximumBytes) {
        throw 'The hard working set limit was not confirmed.'
    }
}
finally {
    $target.Dispose()
}
