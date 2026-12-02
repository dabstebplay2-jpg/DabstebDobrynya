param([ValidateSet('engine','weights','projector','folder')][string]$Kind)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
if ($Kind -eq 'folder') {
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = 'Выберите папку моделей для DD'
    $dialog.ShowNewFolderButton = $true
} else {
    $dialog = [Windows.Forms.OpenFileDialog]::new()
    $dialog.CheckFileExists = $true
    $dialog.Multiselect = $false
    $dialog.Title = switch ($Kind) { 'engine' { 'Выберите файл движка' } 'projector' { 'Выберите проектор mmproj' } default { 'Выберите модель GGUF' } }
    $dialog.Filter = if ($Kind -eq 'engine') { 'Исполняемый файл (*.exe)|*.exe' } else { 'GGUF (*.gguf)|*.gguf' }
}
try {
    if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {
        $selected = if ($Kind -eq 'folder') { $dialog.SelectedPath } else { $dialog.FileName }
        [Console]::WriteLine((ConvertTo-Json -InputObject $selected -Compress))
    } else { [Console]::WriteLine('null') }
} finally { $dialog.Dispose() }
