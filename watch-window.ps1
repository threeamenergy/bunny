# Prints the foreground app, window title and idle seconds as one JSON line every 5 seconds.
# Used by the bunny's rabbit-hole watch. Nothing is written to disk.
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class BunnyWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII p);
  public static uint IdleMs() {
    LII l = new LII(); l.cbSize = (uint)Marshal.SizeOf(l);
    GetLastInputInfo(ref l);
    return unchecked((uint)Environment.TickCount - l.dwTime);
  }
}
"@

while ($true) {
  $h = [BunnyWin]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][BunnyWin]::GetWindowText($h, $sb, 512)
  $procId = [uint32]0
  [void][BunnyWin]::GetWindowThreadProcessId($h, [ref]$procId)
  $name = ''
  try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
  $line = @{ app = $name; title = $sb.ToString(); idle = [int]([BunnyWin]::IdleMs() / 1000) } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
  Start-Sleep -Seconds 5
}
