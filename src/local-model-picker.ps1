param([ValidateSet('engine','weights','folder')][string]$Kind)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
if ($Kind -eq 'folder') {
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = 'Выберите каталог моделей для My AI Hub'
    $dialog.ShowNewFolderButton = $true
} else {
    $dialog = [Windows.Forms.OpenFileDialog]::new()
    $dialog.CheckFileExists = $true
    $dialog.Multiselect = $false
    $dialog.Filter = if ($Kind -eq 'engine') { 'Inference engine (*.exe)|*.exe' } else { 'GGUF (*.gguf)|*.gguf' }
}
try {
    if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {
        $selected = if ($Kind -eq 'folder') { $dialog.SelectedPath } else { $dialog.FileName }
        [Console]::WriteLine((ConvertTo-Json -InputObject $selected -Compress))
    } else { [Console]::WriteLine('null') }
} finally { $dialog.Dispose() }
