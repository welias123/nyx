// Normales Teilen, wenn ein Spiel die Grafikkarte voll auslastet.
//
// Normalerweise verkleinert die Grafikkarte das Bild selbst (NyxCapture.cs). Das kostet den Prozessor fast nichts.
// Bei 100 % Auslastung wartet aber jeder dieser Aufträge 50–100 ms: Statt 60 kommen dann nur rund 20 neue Bilder pro Sekunde an.
// Genau dann – und nur dann – springt dieser Weg ein: Bild über die Kopier-Einheit holen und auf dem Prozessor verkleinern (NyxCopy.cs).
// Kommt die Grafikkarte wieder nach, geht es zurück. Gesendet wird auf beiden Wegen im selben festen Takt.
//
// Zum Testen: NYX_WEG=normal | schnell legt den Weg fest, NYX_STAT=1 schreibt alle 2 Sekunden Messwerte nach stderr.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nyx
{
    static partial class Cap
    {
        sealed class Quick
        {
            public bool On;                     // schneller Weg aktiv
            public bool Taken;                  // Bild für den nächsten Takt schon geholt
            public double Work = 6, Lead = 10;  // so lange dauert ein Bild (ms) / so früh vor dem Takt geht es los
            public byte[] Test;                 // Probebild zum Vergleichen
            public readonly bool Stat = Environment.GetEnvironmentVariable("NYX_STAT") == "1";

            readonly IntPtr adapter, box; readonly int tw, th, fps; readonly double interval; readonly bool forced;
            readonly Stopwatch clock = Stopwatch.StartNew(); readonly object mutex = new object();
            int sw, sh, round, fails;
            FastCopy copy; Shrink shrink; volatile bool built, dead;
            bool want, known;                   // gebraucht / auf diesem PC geprüft
            int ticks, lates, bad, good, need = 15; double share, tryAt, pauseUntil, pause = 30000;

            public Quick(IntPtr adapter, int sw, int sh, int tw, int th, int fps)
            {
                this.adapter = adapter; this.sw = sw; this.sh = sh; this.tw = tw; this.th = th; this.fps = fps; interval = 1000.0 / fps;
                box = U32s(0, 0, 0, sw, sh, 1);
                string way = Environment.GetEnvironmentVariable("NYX_WEG");
                dead = way == "normal";
                if (forced = way == "schnell") { want = true; need = int.MaxValue; Build(); }
            }

            static void Say(string s) { try { Console.Error.WriteLine("WEG " + s); Console.Error.Flush(); } catch { } }

            // ---------- Wann wird gewechselt? ----------
            // Takt über die Grafikkarte: War das Bild vom letzten Takt noch nicht fertig?
            public void Slow(bool late)
            {
                if (dead || want) return;
                ticks++; if (late) lates++;
                if (ticks < fps) return;
                share = lates / (double)ticks; ticks = lates = 0;
                bad = share >= .08 ? bad + 1 : 0;
                if (bad < 2 || clock.ElapsedMilliseconds < pauseUntil) return; // ein kurzer Hänger zählt nicht
                want = true;
                if (built && known) Switch(true, ""); else if (!built) Build();
            }

            // Takt im schnellen Weg: Kam das Bild zu spät? Ist er hier sogar schlechter als vorher die Grafikkarte, dann zurück
            public void Fast(bool late)
            {
                int ms = answer; if (ms >= 0) { answer = -1; Probed(ms); if (!On) return; }
                ticks++; if (late) lates++;
                if (ticks < fps * 2) return;
                double now = lates / (double)ticks; ticks = lates = 0;
                if (now <= share || forced) return;
                pauseUntil = clock.ElapsedMilliseconds + pause; pause *= 2;
                Switch(false, "Prozessor schafft es nicht, " + Math.Round(now * 100) + " % verpasst");
            }

            // Einmal pro Sekunde bekommt die Grafikkarte einen Auftrag nur zum Messen. Ist sie lange genug wieder schnell, geht es zurück.
            // Eigenes Gerät, eigener Faden: Über die Aufnahme selbst geschickt, hielt er sie jedes Mal 100 ms auf.
            volatile int probing, answer = -1; // laufende Nummer / letzte Messung in ms
            void Probe()
            {
                int my = ++probing, w = sw, h = sh; answer = -1;
                new Thread(() =>
                {
                    IntPtr dev = IntPtr.Zero, ctx = IntPtr.Zero; SlowCopy c = null; int lvl;
                    try
                    {
                        if (D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20 | 0x800, IntPtr.Zero, 0, 7, out dev, out lvl, out ctx) < 0) return;
                        IntPtr dx = QI(dev, IID_DxgiDevice); if (dx != IntPtr.Zero) { Fn<IntFn>(dx, 10)(dx, 7); Rel(dx); }
                        c = new SlowCopy(dev, ctx, w, h, tw, th, fps);
                        while (c.Ready && my == probing)
                        {
                            Thread.Sleep(1000);
                            var t = Stopwatch.StartNew();
                            if (!c.Start(IntPtr.Zero, IntPtr.Zero, 0)) return;
                            while (!c.Done() && my == probing) Thread.Sleep(2);
                            if (my == probing) answer = (int)t.ElapsedMilliseconds;
                        }
                    }
                    catch { } // dann bleibt es einfach beim schnellen Weg
                    finally { if (c != null) c.Dispose(); if (ctx != IntPtr.Zero) Rel(ctx); if (dev != IntPtr.Zero) Rel(dev); }
                }) { IsBackground = true }.Start();
            }
            void Probed(int ms)
            {
                if (ms > interval * 1.2) good = 0;
                else if (++good >= need) { need = Math.Min(need * 2, 300); Switch(false, "Grafikkarte kommt wieder nach"); }
            }

            void Switch(bool on, string why)
            {
                On = want = on; Taken = false; ticks = lates = bad = good = 0;
                if (on) Probe(); else probing++;
                Say(on ? "schnell (Grafikkarte voll, " + Math.Round(share * 100) + " % der Bilder verpasst)" : "normal (" + why + ")");
            }

            // ---------- Vorbereiten, nebenbei: Die Aufnahme läuft solange normal weiter ----------
            void Build()
            {
                int my = ++round, w = sw, h = sh;
                new Thread(() =>
                {
                    FastCopy c = null; Shrink s = null; string why;
                    try { c = new FastCopy(adapter, w, h); why = c.Error; if (why == null) s = new Shrink(w, h, tw, th); }
                    catch (Exception e) { why = e.Message; }
                    lock (mutex)
                    {
                        if (my == round && why == null) { copy = c; shrink = s; built = true; return; }
                        if (my == round) { dead = true; Say("schnell geht hier nicht: " + why); }
                    }
                    if (s != null) s.Dispose();
                    if (c != null) c.Dispose();
                }) { IsBackground = true }.Start();
            }
            void Drop()
            {
                lock (mutex)
                {
                    round++; built = known = false;
                    if (shrink != null) shrink.Dispose();
                    if (copy != null) copy.Dispose();
                    shrink = null; copy = null;
                }
            }
            // Der Bildschirm hat eine neue Auflösung
            public void Size(int w, int h)
            {
                if (w == sw && h == sh) return;
                sw = w; sh = h; Marshal.WriteInt32(box, 12, w); Marshal.WriteInt32(box, 16, h);
                if (dead) return;
                On = false; probing++; Drop(); tryAt = 0;
                if (want) Build();
            }

            // ---------- Liefert der schnelle Weg auf dieser Grafikkarte dasselbe Bild? Erst wenn das geprüft ist, wird gewechselt ----------
            public bool TryDue()
            {
                if (!want || On || !built || dead || clock.Elapsed.TotalMilliseconds < tryAt) return false;
                if (known) { Switch(true, ""); return false; }
                if (Test == null) Test = new byte[tw * th * 3 / 2];
                tryAt = double.MaxValue; // erst das Ergebnis abwarten
                return true;
            }
            public void Judge(byte[] real)
            {
                int same = real == null ? 0 : Alike(Test, real, 0, tw, th);
                if (same < 0) { dead = true; Drop(); Say("schnell geht hier nicht: Bild stimmt nicht"); return; }
                tryAt = clock.Elapsed.TotalMilliseconds + 500; // einfarbiges Bild sagt nichts aus → gleich nochmal
                if (same > 0) { known = true; Test = null; if (want) Switch(true, ""); }
            }

            // ---------- Ein Bild holen und umrechnen ----------
            public unsafe bool Fetch(IntPtr tex, byte[] dst)
            {
                double t0 = clock.Elapsed.TotalMilliseconds;
                if (!copy.Get(tex, box, 500))
                {
                    Drop(); bool give = ++fails >= 3; if (give) dead = true;
                    if (On) Switch(false, "Kopie fehlgeschlagen"); else Say("schnell: Kopie fehlgeschlagen");
                    pauseUntil = clock.ElapsedMilliseconds + 10000; want = false; tryAt = 0;
                    return false;
                }
                double t1 = clock.Elapsed.TotalMilliseconds;
                fixed (byte* d = dst) shrink.Run(copy.Data, copy.Pitch, d);
                double t2 = clock.Elapsed.TotalMilliseconds, ms = t2 - t0;
                if (Stat) { sumGet += t1 - t0; sumCalc += t2 - t1; maxWork = Math.Max(maxWork, ms); }
                Work += (ms > Work ? .3 : .03) * (ms - Work);
                Lead = Math.Min(interval * .95, Work + Math.Min(4, interval * .25)); // etwas Luft: So zählt auch ein Bild, das knapp später kommt
                return true;
            }

            // Bis zum nächsten Schritt schlafen. Auf den Punkt muss nur der Takt sein, in dem das Bild rausgeht
            public void Rest(double ms)
            {
                if (!Taken) Thread.Sleep((int)Math.Max(1, ms));
                else if (ms > 2) Thread.Sleep((int)(ms - 1));
                else Thread.SpinWait(200);
            }

            // ---------- Messwerte ----------
            double sumGet, sumCalc, maxWork, statAt = 2000; int fresh, moved, same;
            public void Count(bool pic, bool full)
            {
                if (!Stat) return;
                if (pic) fresh++; else if (full) moved++; else same++;
                double t = clock.Elapsed.TotalMilliseconds; if (t < statAt) return;
                double s = (t - statAt + 2000) / 1000; statAt = t + 2000; int n = Math.Max(1, fresh);
                Console.Error.WriteLine(string.Format(System.Globalization.CultureInfo.InvariantCulture, "STAT weg={0} neu={1:0.0}/s zeiger={2:0.0}/s gleich={3:0.0}/s holen={4:0.0} rechnen={5:0.0} max={6:0.0} vorlauf={7:0.0} zuspaet={8:0}% cpu={9:0.00}",
                    On ? "schnell" : "normal", fresh / s, moved / s, same / s, sumGet / n, sumCalc / n, maxWork, Lead, share * 100, Cpu() / s));
                fresh = moved = same = 0; sumGet = sumCalc = maxWork = 0;
            }
            double lastCpu;
            double Cpu() { double c = Process.GetCurrentProcess().TotalProcessorTime.TotalSeconds, d = c - lastCpu; lastCpu = c; return d; }
        }

        // Schickt Bilder in einem eigenen Faden an Nyx: So kann das nächste schon geholt werden, während das letzte noch rausgeht
        sealed class Sender
        {
            readonly Stream to; readonly AutoResetEvent go = new AutoResetEvent(false); readonly ManualResetEvent idle = new ManualResetEvent(true);
            byte[] data;
            public Sender(Stream to) { this.to = to; new Thread(Loop) { IsBackground = true, Priority = ThreadPriority.Highest }.Start(); }
            public void Wait() { idle.WaitOne(); }
            public void Send(byte[] b) { idle.WaitOne(); idle.Reset(); data = b; go.Set(); }
            void Loop()
            {
                while (true)
                {
                    go.WaitOne();
                    try { to.Write(data, 0, data.Length); to.Flush(); } catch { Restore(); Environment.Exit(0); } // Nyx liest nicht mehr
                    idle.Set();
                }
            }
        }
    }
}
