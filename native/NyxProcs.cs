// NyxProcs – listet Programme mit sichtbarem Fenster (für "Spielt …").
// Läuft dauerhaft und sehr sparsam im Hintergrund, statt alle 20 Sekunden ein ganzes PowerShell zu starten
// (das kostete jedes Mal ~0,7 s Prozessorzeit und ließ Spiel und Stream kurz ruckeln).
//
// Aufruf: NyxProcs.exe <nyx-pid>
// stdin:  jede Zeile "scan" startet einen Suchlauf
// stdout: Zeilen "Name|Pfad|Fenstertitel", danach "END"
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

        static int Main(string[] args)
        {
            int parent = 0;
            if (args.Length > 0) int.TryParse(args[0], out parent);
            if (parent > 0) new Thread(() => { try { Process.GetProcessById(parent).WaitForExit(); } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal; } catch { } // nie dem Spiel im Weg

            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            var stdin = new StreamReader(Console.OpenStandardInput());
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (line.Trim() != "scan") continue;
                try { foreach (string s in Scan()) stdout.WriteLine(s); } catch { }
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

        static string Clean(string s) { return (s ?? "").Replace("\r", " ").Replace("\n", " "); }
    }
}
