# Saves a picture of the Phantom game window without bringing it to the front, using
# PrintWindow with PW_RENDERFULLCONTENT. Unlike a screen capture, it works while the window is
# covered by other windows, and it never captures anything but the game.
param([string]$Out)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PW {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
"@
[PW]::SetProcessDPIAware() | Out-Null
$game = Get-CimInstance Win32_Process -Filter "Name='javaw.exe' or Name='java.exe'" | Where-Object { $_.CommandLine -like '*\.phantom\*' } | Select-Object -First 1
if (-not $game) { "no game process"; exit 1 }
$h = (Get-Process -Id $game.ProcessId).MainWindowHandle
if ($h -eq [IntPtr]::Zero) { "game has no window yet"; exit 1 }
$r = New-Object PW+RECT
[PW]::GetClientRect($h, [ref]$r) | Out-Null
$w = $r.R - $r.L; $ht = $r.B - $r.T
$bmp = New-Object System.Drawing.Bitmap $w, $ht
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
# 1 = client area only, 2 = PW_RENDERFULLCONTENT (needed for OpenGL/DirectX windows)
$ok = [PW]::PrintWindow($h, $hdc, 3)
$g.ReleaseHdc($hdc)
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
"saved $w x $ht (PrintWindow ok: $ok)"
