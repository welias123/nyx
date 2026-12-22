// NyxInput – führt die Maus- und Tastatureingaben der Nyx-Fernsteuerung aus.
// Nyx startet dieses Programm erst, nachdem der PC-Besitzer auf „Erlauben“ geklickt hat, und beendet es bei „Beenden“
// oder Strg+Alt+S. Es geht nicht ins Internet und liest keine Dateien – nur einfache Zeilen von Nyx (stdin):
//   m X Y      Maus auf Pixel X/Y (echte Pixel, über alle Bildschirme)
//   d B | u B  Maustaste drücken | loslassen (0 links, 1 Mitte, 2 rechts, 3 zurück, 4 vor)
//   w N | h N  Mausrad senkrecht | waagerecht (120 = eine Raste)
//   k S E D    Taste mit Scancode S, E=1 erweiterte Taste, D=1 drücken / 0 loslassen
//   r          alles loslassen
// Endet Nyx oder die Verbindung, wird alles losgelassen, was noch gedrückt ist – es bleibt nie eine Taste hängen.
//
// Aufruf: NyxInput.exe <nyx-pid>            (mit Fenster dahinter: Spiel-Modus, siehe NyxInput.Play.cs)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Nyx
{
    static partial class RemoteInput
    {
        [StructLayout(LayoutKind.Sequential)]
        struct MOUSEINPUT { public int dx, dy, mouseData; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)]
        struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
        [StructLayout(LayoutKind.Sequential)]
        struct INPUT { public uint type; public UNION u; }

        [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

        const uint MOVE = 0x0001, WHEEL = 0x0800, HWHEEL = 0x1000, VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;
        const uint KEY_EXTENDED = 1, KEY_UP = 2, KEY_SCANCODE = 8;
        static readonly uint[] DownFlag = { 0x0002, 0x0020, 0x0008, 0x0080, 0x0080 };
        static readonly uint[] UpFlag = { 0x0004, 0x0040, 0x0010, 0x0100, 0x0100 };

        static readonly object gate = new object();
        static readonly HashSet<int> keys = new HashSet<int>();
        static readonly HashSet<int> buttons = new HashSet<int>();

        static void Mouse(uint flags, int dx, int dy, int data)
        {
            var i = new INPUT[1];
            i[0].type = 0;
            i[0].u.mi.dx = dx; i[0].u.mi.dy = dy; i[0].u.mi.mouseData = data; i[0].u.mi.dwFlags = flags;
            SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
        }

        static void Key(int code, bool down)
        {
            var i = new INPUT[1];
            i[0].type = 1;
            i[0].u.ki.wScan = (ushort)(code & 0xFF);
            i[0].u.ki.dwFlags = KEY_SCANCODE | ((code & 0x100) != 0 ? KEY_EXTENDED : 0) | (down ? 0 : KEY_UP);
            SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
        }

        // Pixel -> 0…65535 so umrechnen, dass Windows wieder genau auf demselben Pixel landet (es rundet ab)
        static int Norm(int pixel, int start, int size)
        {
            if (size <= 0) return 0;
            long p = Math.Max(0, Math.Min(size - 1, pixel - start));
            return (int)((p * 65536 + size - 1) / size);
        }

        static void Button(int b, bool down)
        {
            if (b < 0 || b > 4) return;
            if (down) buttons.Add(b);
            else if (!buttons.Remove(b)) return; // nie etwas loslassen, was der Besitzer selbst gerade drückt
            Mouse(down ? DownFlag[b] : UpFlag[b], 0, 0, b == 3 ? 1 : b == 4 ? 2 : 0);
        }

        static void ReleaseAll()
        {
            lock (gate)
            {
                foreach (int k in new List<int>(keys)) Key(k, false);
                keys.Clear();
                foreach (int b in new List<int>(buttons)) Button(b, false);
            }
        }

        static void Handle(string line)
        {
            var a = line.Split(' ');
            lock (gate)
            {
                switch (a[0])
                {
                    case "m":
                        Mouse(MOVE | ABSOLUTE | VIRTUALDESK,
                            Norm(int.Parse(a[1]), GetSystemMetrics(76), GetSystemMetrics(78)),
                            Norm(int.Parse(a[2]), GetSystemMetrics(77), GetSystemMetrics(79)), 0);
                        break;
                    case "d": Button(int.Parse(a[1]), true); break;
                    case "u": Button(int.Parse(a[1]), false); break;
                    case "w": Mouse(WHEEL, 0, 0, int.Parse(a[1])); break;
                    case "h": Mouse(HWHEEL, 0, 0, int.Parse(a[1])); break;
                    case "k":
                        int code = (int.Parse(a[1]) & 0xFF) | (a[2] == "1" ? 0x100 : 0);
                        if (a[3] == "1") { keys.Add(code); Key(code, true); }
                        else if (keys.Remove(code)) Key(code, false);
                        break;
                    case "r": ReleaseAll(); break;
                }
            }
        }

        static int Main(string[] args)
        {
            // Mit echten Pixeln rechnen, auch wenn die Bildschirme unterschiedlich skaliert sind (125 %, 150 % …)
            try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
            catch { try { SetProcessDPIAware(); } catch { } }

            int parent = 0;
            if (args.Length > 0) int.TryParse(args[0], out parent);
            if (parent > 0) new Thread(() =>
            {
                try { Process.GetProcessById(parent).WaitForExit(); } catch { }
                ReleaseAll();
                Environment.Exit(0);
            }) { IsBackground = true }.Start();

            long wnd; // „Play Game by Stream“: nur dieses eine Spiel steuern (NyxInput.Play.cs)
            if (args.Length > 1) return long.TryParse(args[1], out wnd) ? Play(parent, new IntPtr(wnd)) : 1;

            var stdin = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                try { Handle(line.Trim()); } catch { } // kaputte Zeile einfach überspringen
            }
            ReleaseAll();
            return 0;
        }
    }
}
