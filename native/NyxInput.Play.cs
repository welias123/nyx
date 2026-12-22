// NyxInput im Spiel-Modus („Play Game by Stream“): Der Freund steuert NUR dieses eine Spiel, nicht den ganzen PC.
// - Eingaben kommen nur an, solange das Spiel vorne ist. Sonst wird alles verworfen und losgelassen.
// - Tasten, die aus dem Spiel herausführen (Windows-Taste, Alt+Tab, Strg+Esc, Steam-Overlay …), sind gesperrt.
// - Mauszeiger im Spiel unsichtbar (umschauen) → nur Bewegungen; sichtbar (Menü, Inventar) → genaue Position.
//
// Aufruf: NyxInput.exe <nyx-pid> <fenster>
// stdin, zusätzlich zu den Zeilen aus NyxInput.cs:
//   v DX DY     Maus um DX/DY bewegen (rohe Mausschritte, wie eine echte Maus)
//   p E X Y     Zeiger auf X/Y im Spielbild (0…65535). E = Nummer des Zeiger-Stands, den der Freund kennt
//   a           Spiel nach vorne holen
// stdout:
//   s X Y W H             Ausschnitt des Spiels auf dem Bildschirm (Pixel)
//   f 0|1                 Spiel ist vorne
//   c E V R X Y I         Zeiger-Stand Nr. E: V sichtbar, R nur Bewegungen, Position (0…65535), Bild-Nr. I
//   i I HX HY W H PNG     neues Zeiger-Bild (base64)
//   e                     Spiel läuft mit höheren Rechten – Windows lässt dann keine Eingaben zu
//   x                     Spiel wurde geschlossen
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Nyx
{
    static partial class RemoteInput
    {
        [StructLayout(LayoutKind.Sequential)]
        struct CURSORINFO { public int size, flags; public IntPtr cursor; public GameWnd.POINT pos; }
        [StructLayout(LayoutKind.Sequential)]
        struct ICONINFO { public bool icon; public int hx, hy; public IntPtr mask, color; }
        [StructLayout(LayoutKind.Sequential)]
        struct BITMAPINFO { public int type, w, h, stride; public ushort planes, bits; public IntPtr data; }

        [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO i);
        [DllImport("user32.dll")] static extern bool GetClipCursor(out GameWnd.RECT r);
        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
        [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr h, out ICONINFO i);
        [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, uint step, IntPtr brush, uint flags);
        [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int size, out BITMAPINFO b);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int cls, out int info, int size, out int used);
        [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);

        static GameWnd game;
        static GameWnd.RECT view;
        static bool front, frontTold, shown, relative = true, blank, haveView, newImage;
        static int epoch, image, curX, curY, aimX = -1, aimY = -1; // aim = wohin der Freund den Zeiger zuletzt gesetzt hat
        static int asked, moved, held;     // held = so oft hintereinander stand der Zeiger woanders als gesetzt
        static bool askShown, askRel;
        static IntPtr cursor;
        static long cursorAt = -1000, moveAt, posAt;
        static readonly Dictionary<string, int> images = new Dictionary<string, int>();
        static readonly Stopwatch clock = Stopwatch.StartNew();
        static StreamWriter tell;

        static void Tell(string s) { try { tell.Write(s + "\n"); tell.Flush(); } catch { } }

        static int Play(int nyx, IntPtr handle)
        {
            tell = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            game = new GameWnd(handle, nyx);
            timeBeginPeriod(1);
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.High; } catch { } // braucht kaum Leistung, soll aber nie warten
            if (Elevated(game.Pid) && !Elevated((uint)Process.GetCurrentProcess().Id)) Tell("e");
            new Thread(Watch) { IsBackground = true, Priority = ThreadPriority.Highest }.Start();

            var stdin = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                try { lock (gate) HandlePlay(line.Trim()); } catch { } // kaputte Zeile einfach überspringen
            }
            ReleaseAll();
            return 0;
        }

        // ---------- Eingaben ----------
        static void HandlePlay(string line)
        {
            var a = line.Split(' ');
            if (a[0] == "a") { game.Activate(); return; }
            if (a[0] == "r") { ReleaseAll(); return; }
            if (!haveView || !game.InFront()) { ReleaseAll(); return; }
            switch (a[0])
            {
                case "v":
                    if (!relative) return;
                    Mouse(MOVE, int.Parse(a[1]), int.Parse(a[2]), 0);
                    moveAt = clock.ElapsedMilliseconds;
                    break;
                case "p":
                    if (relative || int.Parse(a[1]) != epoch) return; // der Freund kennt den neuen Zeiger-Stand noch nicht
                    int nx = view.L + (int)((long)Clamp(int.Parse(a[2])) * (view.W - 1) / 65535);
                    int ny = view.T + (int)((long)Clamp(int.Parse(a[3])) * (view.H - 1) / 65535);
                    // Rechtsklick + Ziehen dreht oft die Kamera, und manche Spiele setzen den Zeiger dabei ständig zurück:
                    // Dann zählt nur, wie weit er bewegt wurde. Sonst genau dorthin, wo ihn der Freund sieht.
                    if (aimX >= 0 && (held >= 3 || buttons.Contains(1) || buttons.Contains(2))) Mouse(MOVE, nx - aimX, ny - aimY, 0);
                    else Mouse(MOVE | ABSOLUTE | VIRTUALDESK, Norm(nx, GetSystemMetrics(76), GetSystemMetrics(78)), Norm(ny, GetSystemMetrics(77), GetSystemMetrics(79)), 0);
                    aimX = nx; aimY = ny;
                    moveAt = clock.ElapsedMilliseconds;
                    break;
                case "d":
                    KeepInside();
                    int x = aimX, y = aimY;
                    if (relative || x < 0) { var c = Info(); x = c.pos.X; y = c.pos.Y; }
                    if (!game.MineAt(x, y)) return; // dort liegt gerade etwas anderes über dem Spiel
                    Button(int.Parse(a[1]), true);
                    break;
                case "k":
                    if (a[3] == "1" && Leaves(int.Parse(a[1]) & 0xFF, a[2] == "1")) return;
                    Handle(line);
                    break;
                case "u": case "w": case "h": Handle(line); break;
            }
        }
        static int Clamp(int v) { return Math.Max(0, Math.Min(65535, v)); }
        static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

        // Führt diese Taste aus dem Spiel heraus? (Windows, Fensterwechsel, Overlays mit Browser/Shop/Freundesliste)
        static bool Leaves(int sc, bool ext)
        {
            bool alt = Down(0x12) || keys.Contains(0x38) || keys.Contains(0x138), ctrl = Down(0x11) || keys.Contains(0x1D) || keys.Contains(0x11D);
            bool shift = Down(0x10) || keys.Contains(0x2A) || keys.Contains(0x36);
            if (ext) return sc == 0x5B || sc == 0x5C || sc == 0x5D || sc == 0x37; // Windows-Tasten, Menü-Taste, Druck
            if (sc == 0x0F) return alt || shift || ctrl;                 // Alt+Tab, Umschalt+Tab (Steam)
            if (sc == 0x01) return alt || ctrl;                          // Alt+Esc, Strg+Esc, Strg+Umschalt+Esc
            bool fkey = (sc >= 0x3B && sc <= 0x44) || sc == 0x57 || sc == 0x58;
            if (alt && (fkey || sc == 0x39 || sc == 0x2C || sc == 0x13)) return true; // Alt+F4, Alt+Leertaste, Alt+Z (NVIDIA), Alt+R (AMD)
            return shift && (sc >= 0x3B && sc <= 0x3D || sc == 0x29);    // Umschalt+F1–F3 (EA, Ubisoft, Epic), Umschalt+^ (Discord)
        }

        static CURSORINFO Info() { var c = new CURSORINFO(); c.size = Marshal.SizeOf(typeof(CURSORINFO)); GetCursorInfo(ref c); return c; }

        // Unsichtbarer Zeiger auf einen anderen Bildschirm gerutscht (Spiel hält ihn nicht fest)? Zurück ins Spiel, sonst klickt er daneben.
        static void KeepInside()
        {
            if (!relative) return;
            var p = Info().pos;
            if (p.X < view.L || p.Y < view.T || p.X >= view.R || p.Y >= view.B) SetCursorPos((view.L + view.R) / 2, (view.T + view.B) / 2);
        }

        // ---------- Spiel und Mauszeiger beobachten ----------
        static void Watch()
        {
            long slow = -1000;
            while (true)
            {
                Thread.Sleep(4);
                lock (gate)
                {
                    long now = clock.ElapsedMilliseconds;
                    if (now - slow >= 100)
                    {
                        slow = now;
                        if (!game.Alive()) { ReleaseAll(); Tell("x"); Environment.Exit(0); }
                        GameWnd.RECT v; IntPtr m;
                        if (!game.View(out v, out m)) haveView = false;
                        else if (!haveView || v.L != view.L || v.T != view.T || v.R != view.R || v.B != view.B)
                        {
                            haveView = true; view = v;
                            Tell("s " + v.L + " " + v.T + " " + v.W + " " + v.H);
                        }
                    }
                    bool f = haveView && game.InFront();
                    if (f != front || !frontTold) { front = f; frontTold = true; if (!f) ReleaseAll(); Tell("f " + (f ? 1 : 0)); }
                    if (f) WatchCursor(now);
                }
            }
        }

        static void WatchCursor(long now)
        {
            var c = Info();
            bool on = (c.flags & 1) != 0 && c.cursor != IntPtr.Zero;
            if (on && (c.cursor != cursor && now - cursorAt >= 50 || cursor == IntPtr.Zero)) { cursor = c.cursor; cursorAt = now; ReadImage(c.cursor); }
            if (on && blank) on = false; // manche Spiele „verstecken“ den Zeiger mit einem leeren Bild
            GameWnd.RECT clip; GetClipCursor(out clip);
            bool rel = !on || (clip.W <= 3 && clip.H <= 3); // sichtbar, aber festgehalten → auch nur Bewegungen
            int x = c.pos.X, y = c.pos.Y;

            // Neuer Stand muss kurz stabil sein: Viele Spiele blenden den Zeiger beim Bewegen für einzelne Momente um
            if (on != askShown || rel != askRel) { askShown = on; askRel = rel; asked = 0; }
            bool change = (on != shown || rel != relative || epoch == 0) && ++asked >= 3;

            // Zeiger woanders als vom Freund gesetzt? Dann hat ihn das Spiel oder der Besitzer bewegt → dem Freund Bescheid geben
            bool away = !rel && on == shown && (Math.Abs(x - (aimX < 0 ? curX : aimX)) > 1 || Math.Abs(y - (aimY < 0 ? curY : aimY)) > 1);
            held = away ? held + 1 : 0;
            if (away && now - moveAt >= 40) moved++; else moved = 0;
            bool jump = moved >= 2 && now - posAt >= 16;

            if (!change && !jump)
            {
                // Nur ein anderes Zeiger-Bild (z. B. Hand über einem Knopf): gleicher Stand, die Position bleibt beim Freund
                if (newImage && on && shown) { newImage = false; TellCursor(x, y); }
                return;
            }
            if (change && rel != relative && rel) aimX = aimY = -1;
            shown = on; relative = rel; asked = moved = held = 0; posAt = now;
            curX = x; curY = y; if (!rel) { aimX = x; aimY = y; }
            epoch++; newImage = false;
            TellCursor(x, y);
        }
        static void TellCursor(int x, int y)
        {
            int px = (int)(65535L * Math.Max(0, Math.Min(view.W - 1, x - view.L)) / Math.Max(1, view.W - 1));
            int py = (int)(65535L * Math.Max(0, Math.Min(view.H - 1, y - view.T)) / Math.Max(1, view.H - 1));
            Tell("c " + epoch + " " + (shown ? 1 : 0) + " " + (relative ? 1 : 0) + " " + px + " " + py + " " + image);
        }

        // Zeiger-Bild auslesen: einmal auf Schwarz und einmal auf Weiß malen → daraus Farbe und Durchsichtigkeit berechnen
        static void ReadImage(IntPtr h)
        {
            ICONINFO ii;
            if (!GetIconInfo(h, out ii)) return;
            try
            {
                BITMAPINFO bi; GetObject(ii.color != IntPtr.Zero ? ii.color : ii.mask, Marshal.SizeOf(typeof(BITMAPINFO)), out bi);
                int w = bi.w, hh = ii.color != IntPtr.Zero ? bi.h : bi.h / 2;
                if (w < 1 || hh < 1 || w > 256 || hh > 256) return;
                int[] k = Paint(h, w, hh, Color.Black), l = Paint(h, w, hh, Color.White), o = new int[w * hh];
                bool any = false;
                for (int i = 0; i < o.Length; i++)
                {
                    int kr = k[i] >> 16 & 255, kg = k[i] >> 8 & 255, kb = k[i] & 255, d = (l[i] >> 8 & 255) - kg;
                    int al = d < 0 ? 255 : 255 - d; // d < 0: Pixel dreht die Farbe darunter um (Text-Zeiger) → weiß
                    if (al <= 8) continue;
                    any = true;
                    if (d >= 0) { kr = Math.Min(255, kr * 255 / al); kg = Math.Min(255, kg * 255 / al); kb = Math.Min(255, kb * 255 / al); }
                    o[i] = al << 24 | kr << 16 | kg << 8 | kb;
                }
                blank = !any;
                if (blank) return;
                string png;
                using (var b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
                using (var ms = new MemoryStream())
                {
                    var bd = b.LockBits(new Rectangle(0, 0, w, hh), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                    Marshal.Copy(o, 0, bd.Scan0, o.Length); b.UnlockBits(bd);
                    b.Save(ms, ImageFormat.Png); png = Convert.ToBase64String(ms.ToArray());
                }
                string id = ii.hx + "," + ii.hy + "," + png; int n;
                if (!images.TryGetValue(id, out n))
                {
                    if (images.Count >= 200) return; // Spiel erzeugt ständig neue Zeiger → beim letzten bleiben
                    images[id] = n = images.Count + 1;
                    Tell("i " + n + " " + ii.hx + " " + ii.hy + " " + w + " " + hh + " " + png);
                }
                if (n != image) { image = n; newImage = true; }
            }
            finally { if (ii.mask != IntPtr.Zero) DeleteObject(ii.mask); if (ii.color != IntPtr.Zero) DeleteObject(ii.color); }
        }
        static int[] Paint(IntPtr icon, int w, int h, Color back)
        {
            using (var b = new Bitmap(w, h, PixelFormat.Format32bppRgb))
            {
                using (var g = Graphics.FromImage(b)) { g.Clear(back); IntPtr dc = g.GetHdc(); DrawIconEx(dc, 0, 0, icon, w, h, 0, IntPtr.Zero, 3); g.ReleaseHdc(dc); }
                var bd = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
                var o = new int[w * h]; Marshal.Copy(bd.Scan0, o, 0, o.Length); b.UnlockBits(bd);
                return o;
            }
        }

        // Läuft das Programm als Administrator? (Dann verwirft Windows Eingaben von normalen Programmen.)
        static bool Elevated(uint pid)
        {
            IntPtr p = OpenProcess(0x1000, false, pid), t; if (p == IntPtr.Zero) return false;
            try
            {
                if (!OpenProcessToken(p, 8, out t)) return false;
                int on, used; bool ok = GetTokenInformation(t, 20, out on, 4, out used); CloseHandle(t);
                return ok && on != 0;
            }
            finally { CloseHandle(p); }
        }
    }
}
