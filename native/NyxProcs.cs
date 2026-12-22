// NyxProcs – listet Programme mit sichtbarem Fenster (für "Spielt …").
// Läuft dauerhaft und sehr sparsam im Hintergrund, statt alle 20 Sekunden ein ganzes PowerShell zu starten
// (das kostete jedes Mal ~0,7 s Prozessorzeit und ließ Spiel und Stream kurz ruckeln).
//
// Aufruf: NyxProcs.exe <nyx-pid>
// stdin:  jede Zeile "scan" startet einen Suchlauf
//         jede Zeile "windows" listet alle normalen Fenster (für „Play Game by Stream“, nur wenn man den Dialog öffnet)
// stdout: Zeilen "Name|Pfad|Fenstertitel" bzw. "Fenster|PID|X|Y|Name|Pfad|Fenstertitel" (X/Y = Mitte), danach "END"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Nyx
{
    static class Procs
    {
        delegate bool EnumProc(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint n);

        [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
        [StructLayout(LayoutKind.Sequential)] struct PLACEMENT { public int length, flags, show, minX, minY, maxX, maxY; public RECT normal; }
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref PLACEMENT p);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

        static int Main(string[] args)
        {
            int parent = 0;
            if (args.Length > 0) int.TryParse(args[0], out parent);
            if (parent > 0) new Thread(() => { try { Process.GetProcessById(parent).WaitForExit(); } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal; } catch { } // nie dem Spiel im Weg
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // echte Pixel

            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            var stdin = new StreamReader(Console.OpenStandardInput());
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                line = line.Trim();
                if (line != "scan" && line != "windows") continue;
                try { foreach (string s in line == "scan" ? Scan() : Windows()) stdout.WriteLine(s); } catch { }
                stdout.WriteLine("END");
                stdout.Flush();
            }
            return 0;
        }

        static List<string> Scan()
        {
            var seen = new HashSet<uint>();
            var lines = new List<string>();
            var sb = new StringBuilder(512);
            EnumProc cb = (h, l) =>
            {
                if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true; // nur sichtbare Hauptfenster (ohne Besitzer)
                int len = GetWindowTextLength(h);
                if (len <= 0) return true;
                uint pid; GetWindowThreadProcessId(h, out pid);
                if (pid == 0 || !seen.Add(pid)) return true;
                sb.Length = 0; sb.EnsureCapacity(len + 2); GetWindowText(h, sb, len + 1);
                string title = sb.ToString(), file = "";
                IntPtr ph = OpenProcess(0x1000, false, pid); // nur Infos lesen
                if (ph != IntPtr.Zero)
                {
                    var pb = new StringBuilder(1024); uint n = 1024;
                    if (QueryFullProcessImageName(ph, 0, pb, ref n)) file = pb.ToString();
                    CloseHandle(ph);
                }
                string name = file.Length > 0 ? Path.GetFileNameWithoutExtension(file) : "";
                if (name.Length == 0) { try { name = Process.GetProcessById((int)pid).ProcessName; } catch { return true; } }
                lines.Add(Clean(name) + "|" + Clean(file) + "|" + Clean(title));
                return true;
            };
            EnumWindows(cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            return lines;
        }

        static string PathOf(uint pid)
        {
            IntPtr ph = OpenProcess(0x1000, false, pid);
            if (ph == IntPtr.Zero) return "";
            var pb = new StringBuilder(1024); uint n = 1024;
            string file = QueryFullProcessImageName(ph, 0, pb, ref n) ? pb.ToString() : "";
            CloseHandle(ph);
            return file;
        }

        // Alle normalen Fenster, pro Programm nur das größte
        static List<string> Windows()
        {
            var best = new Dictionary<uint, long>(); var lines = new Dictionary<uint, string>(); var order = new List<uint>();
            var sb = new StringBuilder(512);
            EnumProc cb = (h, l) =>
            {
                if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
                int len = GetWindowTextLength(h), cloaked;
                if (len <= 0 || (DwmGetWindowAttribute(h, 14, out cloaked, 4) >= 0 && cloaked != 0)) return true; // unsichtbar geparkte Apps
                RECT r; GetWindowRect(h, out r);
                if (IsIconic(h)) { var p = new PLACEMENT(); p.length = Marshal.SizeOf(typeof(PLACEMENT)); if (GetWindowPlacement(h, ref p)) r = p.normal; }
                long size = (long)(r.R - r.L) * (r.B - r.T);
                if (r.R - r.L < 200 || r.B - r.T < 150) return true;
                uint pid; GetWindowThreadProcessId(h, out pid);
                sb.Length = 0; sb.EnsureCapacity(64); GetClassName(h, sb, 64);
                if (sb.ToString() == "ApplicationFrameWindow") // Store-Apps: das echte Programm steckt darin
                {
                    IntPtr core = FindWindowEx(h, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null); uint real;
                    if (core != IntPtr.Zero && GetWindowThreadProcessId(core, out real) != 0 && real != 0) pid = real;
                }
                long old;
                if (pid == 0 || (best.TryGetValue(pid, out old) && old >= size)) return true;
                sb.Length = 0; sb.EnsureCapacity(len + 2); GetWindowText(h, sb, len + 1);
                string file = PathOf(pid), name = file.Length > 0 ? Path.GetFileNameWithoutExtension(file) : "";
                if (name.Length == 0) { try { name = Process.GetProcessById((int)pid).ProcessName; } catch { return true; } }
                if (!best.ContainsKey(pid)) order.Add(pid);
                best[pid] = size;
                lines[pid] = h.ToInt64() + "|" + pid + "|" + (r.L + r.R) / 2 + "|" + (r.T + r.B) / 2 + "|" + Clean(name) + "|" + Clean(file) + "|" + Clean(sb.ToString());
                return true;
            };
            EnumWindows(cb, IntPtr.Zero); GC.KeepAlive(cb);
            var o = new List<string>(); foreach (uint p in order) o.Add(lines[p]);
            return o;
        }

        static string Clean(string s) { return (s ?? "").Replace("\r", " ").Replace("\n", " "); }
    }
}
