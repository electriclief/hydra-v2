// deskkeys — put text into the desk terminal's keyboard buffer, as if the operator typed it.
//
// The Hermes CLI on this box runs under ConPTY, so AttachConsole() hands back hwnd=0 and WriteConsoleInput has no
// buffer to write to. The only road in is real keyboard input: SendInput at the console window that hosts the CLI.
//
//   usage:  deskkeys.exe  < text-on-stdin
//   exit 0 typed · 2 no console window · 3 could not bring it to the front · 4 SendInput refused
//
// Safety: it will not type into a window it did not name. If the named window is not the foreground window it asks
// Windows to focus it, waits, and verifies; if the verification fails it types nothing at all.
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class DeskKeys
{
    [StructLayout(LayoutKind.Sequential)]
    struct KBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }

    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct INPUT { [FieldOffset(0)] public int type; [FieldOffset(8)] public KBDINPUT ki; }

    delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint n, INPUT[] p, int cb);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    const uint UNICODE = 0x0004, KEYUP = 0x0002;

    static string TitleOf(IntPtr h)
    {
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    static IntPtr FindConsole(string needle)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) =>
        {
            if (!IsWindowVisible(h)) return true;
            string t = TitleOf(h);
            if (t.Length == 0) return true;
            if (t.IndexOf(needle, StringComparison.OrdinalIgnoreCase) < 0) return true;
            uint pid; GetWindowThreadProcessId(h, out pid);
            found = h;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    static int TypeText(string text)
    {
        foreach (char c in text)
        {
            var pair = new INPUT[2];
            pair[0].type = 1; pair[0].ki.wScan = c; pair[0].ki.dwFlags = UNICODE;
            pair[1].type = 1; pair[1].ki.wScan = c; pair[1].ki.dwFlags = UNICODE | KEYUP;
            if (SendInput(2, pair, Marshal.SizeOf(typeof(INPUT))) == 0) return Marshal.GetLastWin32Error();
            Thread.Sleep(4);
        }
        return 0;
    }

    static int Enter()
    {
        var pair = new INPUT[2];
        pair[0].type = 1; pair[0].ki.wVk = 0x0D; pair[0].ki.wScan = 0x1C;
        pair[1].type = 1; pair[1].ki.wVk = 0x0D; pair[1].ki.wScan = 0x1C; pair[1].ki.dwFlags = KEYUP;
        if (SendInput(2, pair, Marshal.SizeOf(typeof(INPUT))) == 0) return Marshal.GetLastWin32Error();
        return 0;
    }

    static int Main(string[] args)
    {
        string needle = args.Length > 0 ? args[0] : "hermes";
        string text = Console.In.ReadToEnd()
            .Replace("\r", " ").Replace("\n", " ").Trim();
        if (text.Length == 0) { Console.WriteLine("nothing to type"); return 1; }

        IntPtr h = FindConsole(needle);
        if (h == IntPtr.Zero) { Console.WriteLine("no window titled *" + needle + "*"); return 2; }

        string title = TitleOf(h);
        bool wasTop = GetForegroundWindow() == h;

        if (!wasTop)
        {
            ShowWindow(h, 9);                       // SW_RESTORE
            SetForegroundWindow(h);
            for (int i = 0; i < 40 && GetForegroundWindow() != h; i++) Thread.Sleep(50);
            if (GetForegroundWindow() != h) { Console.WriteLine("could not focus '" + title + "'"); return 3; }
        }

        int err = TypeText(text);
        if (err != 0) { Console.WriteLine("SendInput refused: " + err); return 4; }
        Thread.Sleep(120);
        err = Enter();
        if (err != 0) { Console.WriteLine("SendInput(enter) refused: " + err); return 4; }

        Console.WriteLine("typed " + text.Length + " chars into '" + title + "' (wasTop=" + wasTop + ")");
        return 0;
    }
}
