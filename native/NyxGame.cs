// Das Fenster des Spiels bei „Play Game by Stream“ – gemeinsam für NyxCapture.exe (Bild) und NyxInput.exe (Maus/Tastatur).
// Beide müssen exakt denselben Ausschnitt benutzen, sonst landen Klicks daneben.
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace Nyx
{
    sealed class GameWnd
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int L, T, R, B; public int W { get { return R - L; } } public int H { get { return B - T; } } }
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)]
        struct MONITORINFO { public int size; public RECT mon, work; public uint flags; }
        delegate bool EnumProc(IntPtr h, IntPtr l);

        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
        [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

        // Mit echten Pixeln rechnen, auch wenn die Bildschirme unterschiedlich skaliert sind (125 %, 150 % …)
        public static void RealPixels() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } }

        public IntPtr Handle { get; private set; }
        public uint Pid { get { return pid; } }
        readonly uint pid, nyxPid;
        readonly bool frame; // Fenster von Store-Apps gehören alle demselben Windows-Programm

        public GameWnd(IntPtr handle, int nyx)
        {
            Handle = handle; nyxPid = (uint)nyx;
            GetWindowThreadProcessId(handle, out pid);
            var sb = new StringBuilder(64); GetClassName(handle, sb, 64);
            frame = sb.ToString() == "ApplicationFrameWindow";
        }

        static uint PidOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }

        // Gibt es das Spiel noch? Manche Spiele öffnen beim Wechsel der Auflösung ein neues Fenster – dann mit dem größten weitermachen.
        public bool Alive()
        {
            if (IsWindow(Handle) && PidOf(Handle) == pid) return true;
            if (frame || pid == 0) return false;
            IntPtr best = IntPtr.Zero; long size = 0;
            EnumProc cb = (h, l) =>
            {
                RECT r;
                if (PidOf(h) == pid && IsWindowVisible(h) && GetClientRect(h, out r) && (long)r.W * r.H > size) { size = (long)r.W * r.H; best = h; }
                return true;
            };
            EnumWindows(cb, IntPtr.Zero); GC.KeepAlive(cb);
            if (size < 200 * 150) return false;
            Handle = best;
            return true;
        }

        // Ist das Spiel (oder ein Fenster, das direkt dazugehört) gerade vorne? Nur dann darf etwas gesteuert werden.
        public bool InFront() { return Mine(GetForegroundWindow()); }
        public bool Mine(IntPtr h) { return h != IntPtr.Zero && (h == Handle || GetAncestor(h, 3) == Handle); }
        public bool MineAt(int x, int y) { return Mine(GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2)); }

        // Der sichtbare Teil des Spielbilds in Bildschirm-Pixeln (ohne Rahmen und Titelleiste)
        public bool View(out RECT v, out IntPtr monitor)
        {
            v = new RECT(); monitor = IntPtr.Zero;
            IntPtr h = Handle; RECT c; var p = new POINT();
            if (IsIconic(h) || !IsWindowVisible(h) || !GetClientRect(h, out c) || !ClientToScreen(h, ref p)) return false;
            monitor = MonitorFromWindow(h, 2);
            var mi = new MONITORINFO(); mi.size = Marshal.SizeOf(typeof(MONITORINFO));
            if (!GetMonitorInfo(monitor, ref mi)) return false;
            v.L = Math.Max(p.X, mi.mon.L); v.T = Math.Max(p.Y, mi.mon.T);
            v.R = Math.Min(p.X + c.R, mi.mon.R); v.B = Math.Min(p.Y + c.B, mi.mon.B);
            v.R -= v.W & 1; v.B -= v.H & 1; // Videobilder brauchen gerade Maße
            return v.W >= 160 && v.H >= 120;
        }

        // Liegt etwas anderes über dem Spiel? Dann wird das Bild angehalten – der Freund soll nur das Spiel sehen.
        public bool Covered(RECT v)
        {
            if (InFront()) return false;
            // Das Fenster, das jetzt vorne ist, zählt auch, wenn es klein ist (16 Pixel Luft: Windows-Fenster haben unsichtbare Ränder)
            IntPtr f = GetForegroundWindow(); RECT r;
            if (f != IntPtr.Zero && GetWindowRect(f, out r) && Math.Min(r.R, v.R) - Math.Max(r.L, v.L) > 16 && Math.Min(r.B, v.B) - Math.Max(r.T, v.T) > 16)
                for (IntPtr up = GetWindow(Handle, 3); up != IntPtr.Zero; up = GetWindow(up, 3)) if (up == f) return true;
            for (int i = 0; i < 25; i++)
            {
                IntPtr w = GetAncestor(WindowFromPoint(new POINT { X = v.L + v.W * (i % 5 * 2 + 1) / 10, Y = v.T + v.H * (i / 5 * 2 + 1) / 10 }), 2);
                if (Mine(w)) continue;
                // Der kleine Nyx-Balken („Ben spielt …“) liegt immer darüber und zählt nicht
                if (PidOf(w) == nyxPid && (GetWindowLong(w, -20) & 0x08000008) == 0x08000008) continue;
                return true;
            }
            return false;
        }

        public void Activate()
        {
            if (IsIconic(Handle)) ShowWindow(Handle, 9);
            SetForegroundWindow(Handle);
        }
    }
}
