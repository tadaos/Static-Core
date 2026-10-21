# Print the SDDL (owner + DACL + integrity label) of named pipes. Read-only inspection.
param([string[]]$Names)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PipeSd {
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern IntPtr CreateFileW(string n, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern uint GetSecurityInfo(IntPtr h, int type, uint info, IntPtr o, IntPtr g, IntPtr d, IntPtr s, out IntPtr sd);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd, uint rev, uint info, out IntPtr str, out uint len);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
  public static string Get(string name) {
    // READ_CONTROL only; OPEN_EXISTING
    IntPtr h = CreateFileW(@"\\.\pipe\" + name, 0x00020000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return "open failed: " + Marshal.GetLastWin32Error();
    try {
      IntPtr sd; uint info = 0x1 | 0x4 | 0x10; // OWNER | DACL | LABEL
      uint r = GetSecurityInfo(h, 6 /*SE_KERNEL_OBJECT*/, info, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd);
      if (r != 0) return "GetSecurityInfo failed: " + r;
      IntPtr s; uint len;
      ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, info, out s, out len);
      string res = Marshal.PtrToStringUni(s); LocalFree(s); LocalFree(sd); return res;
    } finally { CloseHandle(h); }
  }
}
"@
foreach ($n in $Names) { "== $n"; [PipeSd]::Get($n) }
