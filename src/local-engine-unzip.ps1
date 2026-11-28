param(
    [Parameter(Mandatory=$true)][string]$Archive,
    [Parameter(Mandatory=$true)][string]$Destination
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$plan = [Collections.Generic.List[object]]::new()
$total = 0L
try {
    if ($zip.Entries.Count -gt 12000) { throw 'Too many ZIP entries.' }
    foreach ($entry in $zip.Entries) {
        $directory = $entry.FullName.EndsWith('/')
        $name = $entry.FullName.TrimEnd('/')
        if ($entry.FullName.Contains('\') -or $entry.FullName.StartsWith('/') -or !$name -or $name.Length -gt 1024) {
            throw 'Invalid archive path.'
        }
        foreach ($part in $name.Split('/')) {
            if (!$part -or $part.Length -gt 255 -or $part -match '[\x00-\x1F:*?"<>|]|[. ]$|^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)') {
                throw 'Invalid archive path segment.'
            }
        }
        $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name))
        if (!$target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or !$seen.Add($target)) {
            throw 'Archive path escapes the destination or is duplicated.'
        }
        $attrs = [int64]$entry.ExternalAttributes
        $type = ($attrs -shr 16) -band 0xF000
        if (($attrs -band 0x400) -or ($type -notin 0, 0x4000, 0x8000)) { throw 'Archive contains a link or special entry.' }
        $total += $entry.Length
        if ($entry.Length -gt 8GB -or $total -gt 16GB) { throw 'Archive is too large after extraction.' }
        if (Test-Path -LiteralPath $target) {
            $existing = Get-Item -LiteralPath $target -Force
            if (!$directory -or !$existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'Archive would overwrite an existing entry.'
            }
        }
        $plan.Add([pscustomobject]@{ Entry = $entry; Target = $target; Directory = $directory })
    }
    foreach ($item in $plan) {
        if ($item.Directory) {
            [void][IO.Directory]::CreateDirectory($item.Target)
        } else {
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Target))
            [void]([IO.Compression.ZipFileExtensions]::ExtractToFile($item.Entry, $item.Target, $false))
            if ((Get-Item -LiteralPath $item.Target).Length -ne $item.Entry.Length) { throw 'Extracted size does not match ZIP metadata.' }
        }
    }
} finally { $zip.Dispose() }
