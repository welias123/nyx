// NyxCapture im Spiel-Modus („Play Game by Stream“).
// Unterschied zum normalen Teilen: Es wird nur das Fenster des Spiels aufgenommen, und jedes neue Bild geht SOFORT raus,
// statt auf den nächsten festen Takt zu warten. Das normale Teilen (NyxCapture.cs) bleibt davon unberührt.
//
// Aufruf: NyxCapture.exe <nyx-pid> 0 0 <maxHöhe> <fps> 0 <gpu-pids> <fenster> [stat] [langsam]
// Ausgabe wie beim normalen Teilen. Der Mauszeiger ist nie im Bild – den malt Nyx beim Freund selbst (ohne Verzögerung).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nyx
{
    static partial class Cap
    {
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyRegFn(IntPtr s, IntPtr dst, uint dSub, uint x, uint y, uint z, IntPtr src, uint sSub, IntPtr box);

        static bool playStat;
        static int fastFails, slowFails; // schneller Weg: ab 3 nur noch über den Video-Prozessor
        static bool fastChecked;         // erstes Bild vom schnellen Weg mit dem Video-Prozessor verglichen?

        static int Play(string[] a)
        {
            int nyx = int.Parse(a[0]), maxH = int.Parse(a[3]), fps = Math.Max(1, Math.Min(240, int.Parse(a[4])));
            playStat = a.Length > 8 && a[8] == "stat"; if (a.Length > 9 && a[9] == "langsam") fastFails = 3;
            GameWnd.RealPixels();
            new Thread(() => { try { var s = Console.OpenStandardInput(); var b = new byte[64]; while (s.Read(b, 0, b.Length) > 0) { } } catch { } Restore(); Environment.Exit(0); }) { IsBackground = true }.Start();
            new Thread(() => { try { Process.GetProcessById(nyx).WaitForExit(); } catch { } Restore(); Environment.Exit(0); }) { IsBackground = true }.Start();
            timeBeginPeriod(1);
            Console.Error.WriteLine("PRIO " + Boost(a[6]));

            var game = new GameWnd(new IntPtr(long.Parse(a[7])), nyx);
            string size = "";
            while (game.Alive())
            {
                try { PlaySession(game, maxH, fps, ref size); }
                catch (System.IO.IOException) { break; } // Nyx liest nicht mehr
                Thread.Sleep(60); // andere Größe, anderer Bildschirm oder Bild kurz weg → neu aufbauen
            }
            Restore();
            return 0;
        }

        static unsafe void PlaySession(GameWnd game, int maxH, int fps, ref string size)
        {
            GameWnd.RECT v; IntPtr monitor;
            if (!game.View(out v, out monitor)) return;
            var own = new List<IntPtr>(); // alles, was am Ende freigegeben werden muss
            FastCopy fast = null; Shrink shrink = null; SlowCopy slow = null, probe = null; Belt belt = null;
            try
            {
                // ---------- Bildschirm finden, auf dem das Spiel läuft ----------
                Guid fid = IID_Factory1; IntPtr factory; if (CreateDXGIFactory1(ref fid, out factory) < 0) return; own.Add(factory);
                IntPtr desc = Mem(96), adapter = IntPtr.Zero, output = IntPtr.Zero; int left = 0, top = 0, rot = 0;
                for (uint i = 0; output == IntPtr.Zero; i++)
                {
                    IntPtr ad; if (Fn<IdxOutFn>(factory, 12)(factory, i, out ad) < 0) break; own.Add(ad);
                    for (uint o = 0; ; o++)
                    {
                        IntPtr op; if (Fn<IdxOutFn>(ad, 7)(ad, o, out op) < 0) break; own.Add(op);
                        Fn<PtrFn>(op, 7)(op, desc);
                        if (Marshal.ReadIntPtr(desc, 88) != monitor) continue;
                        adapter = ad; output = op; left = Marshal.ReadInt32(desc, 64); top = Marshal.ReadInt32(desc, 68); rot = Marshal.ReadInt32(desc, 84);
                        break;
                    }
                }
                Marshal.FreeHGlobal(desc);
                if (output == IntPtr.Zero) return;
                if (rot > 1) Fail("gedrehter Bildschirm");

                IntPtr dev, ctx; int lvl;
                if (D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20 | 0x800, IntPtr.Zero, 0, 7, out dev, out lvl, out ctx) < 0) return;
                own.Add(dev); own.Add(ctx);
                IntPtr dxgiDev = QI(dev, IID_DxgiDevice);
                if (dxgiDev != IntPtr.Zero) { Fn<IntFn>(dxgiDev, 10)(dxgiDev, 7); own.Add(dxgiDev); }
                IntPtr out1 = QI(output, IID_Output1); if (out1 == IntPtr.Zero) return; own.Add(out1);
                IntPtr dup; if (Fn<DupFn>(out1, 22)(out1, dev, out dup) < 0) return; own.Add(dup); // z. B. gerade UAC-Abfrage → gleich nochmal
                IntPtr dd = Mem(36); Fn<PtrFn>(dup, 7)(dup, dd);
                int hzN = Marshal.ReadInt32(dd, 8), hzD = Marshal.ReadInt32(dd, 12), hz = hzD > 0 ? (int)Math.Round(hzN / (double)hzD) : 60;
                Marshal.FreeHGlobal(dd);

                // ---------- Maße: nie größer als 1080p, Seitenverhältnis vom Spiel ----------
                int cw = v.W, ch = v.H; double s = Math.Min(1.0, Math.Min(maxH * 16.0 / 9 / cw, maxH / (double)ch));
                int tw = Math.Max(2, (int)Math.Round(cw * s) & ~1), th = Math.Max(2, (int)Math.Round(ch * s) & ~1);

                // ---------- Schneller Weg (NyxCopy.cs), sonst über den Video-Prozessor ----------
                if (fastFails < 3)
                {
                    fast = new FastCopy(adapter, cw, ch, fps > 60 ? Belt.SLOTS : 1);
                    if (fast.Error != null) { Console.Error.WriteLine("LANGSAM " + fast.Error); Console.Error.Flush(); fastFails = 3; fast.Dispose(); fast = null; }
                    else shrink = new Shrink(cw, ch, tw, th);
                }
                if (fast == null && !(slow = new SlowCopy(dev, ctx, cw, ch, tw, th, fps)).Ready) { if (++slowFails > 25) Fail("Video-Prozessor fehlt"); return; }
                if (fast != null && !fastChecked && !(probe = new SlowCopy(dev, ctx, cw, ch, tw, th, fps)).Ready) { probe.Dispose(); probe = null; fastChecked = true; } // nichts zum Vergleichen da

                var acquire = Fn<AcqFn>(dup, 8); var release = Fn<VoidHrFn>(dup, 14);
                byte[] buf = new byte[16 + tw * th * 3 / 2], rep = new byte[16];
                WriteHead(buf, 0, tw, th); WriteHead(rep, 1, tw, th);
                IntPtr info = Mem(48), box = U32s(v.L - left, v.T - top, 0, v.R - left, v.B - top, 1);
                var stdout = Console.OpenStandardOutput();
                string now0 = tw + " " + th + " " + hz;
                if (now0 != size) { Console.Error.WriteLine((size == "" ? "OK " : "NEU ") + now0); Console.Error.Flush(); size = now0; }

                var clock = Stopwatch.StartNew(); double interval = 1000.0 / fps, nextSend = 0, lastOut = 0, lastCheck = -1000, statAt = 2000, probeAt = 0;
                bool have = false, hidden = false; int reps = 0;
                var age = new List<double>(); var got = new List<double>(); var calc = new List<double>(); var wr = new List<double>();
                Action<long> send = made =>
                {
                    double w0 = clock.Elapsed.TotalMilliseconds;
                    if (playStat) age.Add((Stopwatch.GetTimestamp() - made) * 1000.0 / Stopwatch.Frequency);
                    Stamp(buf, made * 1000.0 / Stopwatch.Frequency); Count(buf);
                    lock (outLock) { stdout.Write(buf, 0, buf.Length); stdout.Flush(); }
                    have = true; lastOut = clock.Elapsed.TotalMilliseconds;
                    if (playStat) wr.Add(lastOut - w0);
                };
                if (fps > 60 && fast != null && probe == null) belt = new Belt(fast, shrink, stdout, tw, th); // bei 60 FPS reicht die Zeit auch nacheinander
                while (true)
                {
                    double now = clock.Elapsed.TotalMilliseconds;
                    if (belt != null)
                    {
                        if (belt.Lost) throw new System.IO.IOException(); // Nyx liest nicht mehr
                        if (belt.Sent > 0) { have = true; lastOut = Math.Max(lastOut, now - belt.SinceOut); }
                    }
                    if (now - lastCheck >= 80)
                    {
                        lastCheck = now;
                        GameWnd.RECT n; IntPtr m;
                        if (!game.Alive()) return;
                        bool ok = game.View(out n, out m);
                        if (ok && (m != monitor || n.W != cw || n.H != ch)) return;
                        if (ok && (n.L != v.L || n.T != v.T)) { Marshal.FreeHGlobal(box); box = U32s(n.L - left, n.T - top, 0, n.R - left, n.B - top, 1); v = n; }
                        hidden = !ok || game.Covered(n); // minimiert oder verdeckt → letztes Bild bleibt stehen
                    }

                    if ((slow != null && slow.InFlight >= 2) || now < nextSend - 3)
                    {
                        Thread.Sleep(slow != null && slow.InFlight > 0 ? 1 : (int)Math.Max(1, Math.Min(20, nextSend - 3 - now)));
                    }
                    else
                    {
                        // Ab jetzt zählt das nächste neue Bild: warten, bis es da ist, und sofort los
                        double wait = slow != null && slow.InFlight > 0 ? 1 : have ? lastOut + interval * 1.5 - now : 50;
                        if (belt != null && !belt.Idle) wait = Math.Max(wait, 2); // gerade ist noch ein Bild unterwegs
                        IntPtr res; int hr = acquire(dup, (uint)Math.Max(0, Math.Min(50, Math.Ceiling(wait))), info, out res);
                        if (hr >= 0)
                        {
                            long t = Marshal.ReadInt64(info, 0), t0 = Stopwatch.GetTimestamp(); bool ok = false, broken = false, compare = false; int slot = 0;
                            Interlocked.Add(ref drawn, Marshal.ReadInt32(info, 16)); // so viele Bilder hat das Spiel seit dem letzten Mal gemalt
                            if (!hidden) hidden = game.Covered(v); // gerade weggewechselt? Dann darf schon dieses Bild nicht mehr raus
                            IntPtr tex = t != 0 && res != IntPtr.Zero && !hidden ? QI(res, IID_Tex2D) : IntPtr.Zero;
                            if (tex != IntPtr.Zero)
                            {
                                if (belt != null) { ok = fast.Get(tex, box, 500, slot = belt.Free()); broken = !ok; }
                                else if (fast != null)
                                {
                                    ok = fast.Get(tex, box, 500); broken = !ok;
                                    compare = ok && probe != null && now >= probeAt && probe.Start(tex, box, t);
                                }
                                else ok = slow.Start(tex, box, t);
                                Rel(tex);
                            }
                            if (res != IntPtr.Zero) Rel(res);
                            release(dup);
                            if (broken) { fastFails++; Console.Error.WriteLine("LANGSAM Kopie " + fastFails); Console.Error.Flush(); return; }
                            if (ok)
                            {
                                now = clock.Elapsed.TotalMilliseconds;
                                nextSend = Math.Max(nextSend, now - interval) + interval; // im Schnitt nie mehr als die gewählten FPS
                                if (belt != null)
                                {
                                    if (playStat) got.Add((Stopwatch.GetTimestamp() - t0) * 1000.0 / Stopwatch.Frequency);
                                    belt.Put(slot, t);
                                }
                                else if (fast != null)
                                {
                                    long t1 = Stopwatch.GetTimestamp();
                                    fixed (byte* d = buf) shrink.Run(fast.Data, fast.Pitch, d + 16);
                                    if (compare)
                                    {
                                        int same = Compare(probe, buf, tw, th);
                                        probeAt = now + 500; // einfarbiges Bild sagt nichts aus → später nochmal
                                        if (same < 0) { fastFails = 3; Console.Error.WriteLine("LANGSAM Bild stimmt nicht"); Console.Error.Flush(); return; }
                                        if (same > 0) { fastChecked = true; probe.Dispose(); probe = null; if (playStat) Console.Error.WriteLine("STAT Vergleich ok"); }
                                    }
                                    if (playStat) { got.Add((t1 - t0) * 1000.0 / Stopwatch.Frequency); calc.Add((Stopwatch.GetTimestamp() - t1) * 1000.0 / Stopwatch.Frequency); }
                                    send(t);
                                    if (fps > 60 && probe == null) belt = new Belt(fast, shrink, stdout, tw, th); // das Bild stimmt: ab jetzt alles gleichzeitig
                                }
                            }
                        }
                        else if (hr != WAIT_TIMEOUT) return; // Auflösung/Vollbild gewechselt → neu aufbauen
                    }
                    long born; while (slow != null && slow.Take(buf, out born)) send(born);
                    if (have && (slow == null || slow.InFlight == 0) && (belt == null || belt.Idle) && clock.Elapsed.TotalMilliseconds - (belt == null ? lastOut : Math.Max(lastOut, clock.Elapsed.TotalMilliseconds - belt.SinceOut)) >= interval * 1.5)
                    {
                        Stamp(rep, Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency);
                        lock (outLock) { stdout.Write(rep, 0, 16); stdout.Flush(); } reps++;
                        lastOut = clock.Elapsed.TotalMilliseconds;
                    }
                    if (playStat && now >= statAt)
                    {
                        statAt = now + 2000;
                        Func<List<double>, string> q = l => { if (l.Count == 0) return "-"; l.Sort(); string r = string.Format("{0:0.0}/{1:0.0}", l[l.Count / 2], l[(int)(l.Count * .95)]); l.Clear(); return r; };
                        if (belt != null) belt.Stats(age, calc, wr);
                        Console.Error.WriteLine("STAT weg=" + (belt != null ? "schnell3" : fast != null ? "schnell" : "langsam") + " ausgelassen=" + (belt != null ? belt.Skipped : 0) + " bilder=" + age.Count / 2 + " wiederholt=" + reps / 2 + " alter=" + q(age) + " holen=" + q(got) + " rechnen=" + q(calc) + " schreiben=" + q(wr) + " verdeckt=" + hidden);
                        reps = 0;
                    }
                }
            }
            finally
            {
                if (belt != null) belt.Dispose(); // zuerst: benutzt die Puffer von beiden
                if (shrink != null) shrink.Dispose();
                if (fast != null) fast.Dispose();
                if (slow != null) slow.Dispose();
                if (probe != null) probe.Dispose();
                for (int i = own.Count - 1; i >= 0; i--) Rel(own[i]);
            }
        }

        static readonly object outLock = new object(); // nie zwei Bilder gleichzeitig in die Ausgabe
        static int drawn, told;                        // vom Spiel gemalte Bilder: insgesamt und schon gemeldet
        // Steht im Kopf neben der Art vom Bild (untere 8 Bit): So sieht Nyx, ob das Spiel selbst nicht mehr Bilder schafft
        static void Count(byte[] b)
        {
            int d = Volatile.Read(ref drawn), n = Math.Max(0, Math.Min(0xFFFF, d - told)); told = d;
            b[5] = (byte)n; b[6] = (byte)(n >> 8);
        }

        // Der schnelle Weg in drei Schritten, die gleichzeitig laufen: Während ein Bild verkleinert wird, holt die Aufnahme schon das nächste,
        // und das davor geht raus. Nacheinander reichte das beim Zocken nur für rund 75 Bilder pro Sekunde.
        // Zwischen den Schritten wartet immer nur das NEUESTE Bild: Kommt ein Schritt nicht nach, fällt das ältere weg, statt dass sich etwas staut.
        sealed unsafe class Belt : IDisposable
        {
            public const int SLOTS = 3; // einer wird gefüllt, einer gelesen, einer wartet
            sealed class Relay
            {
                readonly AutoResetEvent bell = new AutoResetEvent(false); readonly object key = new object(); int ready = -1, busy = -1; bool quit; public int Skipped;
                public int Free() { lock (key) { for (int i = 0; i < SLOTS; i++) if (i != ready && i != busy) return i; } return 0; }
                public void Put(int i) { lock (key) { if (ready >= 0) Skipped++; ready = i; } bell.Set(); }
                public int Take()
                {
                    while (true)
                    {
                        lock (key) { busy = -1; if (quit) return -1; if (ready >= 0) { busy = ready; ready = -1; return busy; } }
                        bell.WaitOne();
                    }
                }
                public bool Idle { get { lock (key) return ready < 0 && busy < 0; } }
                public void Stop() { lock (key) quit = true; bell.Set(); }
            }
            readonly Relay shots = new Relay(), done = new Relay();
            readonly long[] shotAt = new long[SLOTS], doneAt = new long[SLOTS]; readonly byte[][] outs = new byte[SLOTS][];
            readonly Thread calc, write; readonly List<double> sAge = new List<double>(), sCalc = new List<double>(), sWrite = new List<double>();
            long outAt; int sent; volatile bool lost;
            public bool Lost { get { return lost; } }
            public int Sent { get { return Volatile.Read(ref sent); } }
            public double SinceOut { get { return (Stopwatch.GetTimestamp() - Volatile.Read(ref outAt)) * 1000.0 / Stopwatch.Frequency; } }
            public int Skipped { get { return shots.Skipped + done.Skipped; } }
            public bool Idle { get { return shots.Idle && done.Idle; } }
            public int Free() { return shots.Free(); }
            public void Put(int slot, long made) { shotAt[slot] = made; shots.Put(slot); }

            public Belt(FastCopy fast, Shrink shrink, System.IO.Stream to, int tw, int th)
            {
                for (int i = 0; i < SLOTS; i++) WriteHead(outs[i] = new byte[16 + tw * th * 3 / 2], 0, tw, th);
                calc = new Thread(() =>
                {
                    int s; while ((s = shots.Take()) >= 0)
                    {
                        int o = done.Free(); long t0 = Stopwatch.GetTimestamp();
                        fixed (byte* d = outs[o]) shrink.Run(fast.At(s), fast.Pitch, d + 16);
                        doneAt[o] = shotAt[s]; Note(sCalc, t0);
                        done.Put(o);
                    }
                }) { IsBackground = true, Priority = ThreadPriority.Highest };
                write = new Thread(() =>
                {
                    int o; while ((o = done.Take()) >= 0)
                    {
                        byte[] b = outs[o]; long t0 = Stopwatch.GetTimestamp();
                        Note(sAge, doneAt[o]); Stamp(b, doneAt[o] * 1000.0 / Stopwatch.Frequency); Count(b);
                        try { lock (outLock) { to.Write(b, 0, b.Length); to.Flush(); } } catch (System.IO.IOException) { lost = true; return; }
                        Volatile.Write(ref outAt, Stopwatch.GetTimestamp()); Interlocked.Increment(ref sent); Note(sWrite, t0);
                    }
                }) { IsBackground = true, Priority = ThreadPriority.Highest };
                Volatile.Write(ref outAt, Stopwatch.GetTimestamp());
                calc.Start(); write.Start();
            }
            void Note(List<double> l, long since) { if (playStat) lock (sAge) l.Add((Stopwatch.GetTimestamp() - since) * 1000.0 / Stopwatch.Frequency); }
            public void Stats(List<double> age, List<double> c, List<double> w) { lock (sAge) { age.AddRange(sAge); c.AddRange(sCalc); w.AddRange(sWrite); sAge.Clear(); sCalc.Clear(); sWrite.Clear(); } }
            // Das Umrechnen liest aus Puffern, die gleich freigegeben werden: Darauf wird gewartet. Das Schreiben braucht nur eigenen Speicher
            public void Dispose() { shots.Stop(); calc.Join(); done.Stop(); write.Join(200); }
        }

        // Liefert der schnelle Weg auf dieser Grafikkarte wirklich dasselbe Bild? 1 = ja, -1 = nein, 0 = noch nicht zu sagen
        static int Compare(SlowCopy probe, byte[] buf, int tw, int th)
        {
            var o = new byte[buf.Length]; long made; var t = Stopwatch.StartNew();
            while (!probe.Take(o, out made)) { if (t.ElapsedMilliseconds > 500 || probe.InFlight == 0) return 0; Thread.Sleep(1); }
            return Alike(buf, o, 16, tw, th);
        }
        static int Alike(byte[] buf, byte[] o, int off, int tw, int th)
        {
            int lo = 255, hi = 0, bad = 0; const int N = 24, B = 8;
            if (tw < N * B || th < N * B) return 1;
            for (int gy = 0; gy < N; gy++) for (int gx = 0; gx < N; gx++)
            {
                int x0 = (tw - B) * gx / (N - 1), y0 = (th - B) * gy / (N - 1), a = 0, b = 0;
                for (int y = y0; y < y0 + B; y++) for (int x = x0; x < x0 + B; x++) { int i = off + y * tw + x; a += buf[i]; b += o[i]; }
                a /= B * B; b /= B * B; lo = Math.Min(lo, b); hi = Math.Max(hi, b);
                if (Math.Abs(a - b) > 20) bad++;
            }
            if (bad > N * N / 10) return -1;
            return hi - lo > 24 ? 1 : 0;
        }

        // Ersatz-Weg ohne Direct3D 12: Der Video-Prozessor der Grafikkarte verkleinert und rechnet um.
        // Unter Volllast stellt sich jeder Auftrag hinter dem Spiel an. Darum gibt es pro Bild genau EINEN und nie mehr als zwei gleichzeitig.
        sealed class SlowCopy : IDisposable
        {
            const int RING = 2, STILL_DRAWING = unchecked((int)0x887A000A), DO_NOT_WAIT = 0x100000;
            readonly List<IntPtr> own = new List<IntPtr>(); readonly int tw, th; readonly IntPtr ctx;
            readonly IntPtr inTex, outTex, vctx, vp, outView, streams = Mem(72), mapped = Mem(16);
            readonly IntPtr[] stages = new IntPtr[RING]; readonly long[] born = new long[RING]; int head, tail;
            readonly CopyFn copy; readonly CopyRegFn copyReg; readonly MapFn map; readonly UnmapFn unmap; readonly BltFn blt; readonly FlushFn flush;
            public readonly bool Ready; public int InFlight;

            public SlowCopy(IntPtr dev, IntPtr ctx, int cw, int ch, int tw, int th, int fps)
            {
                this.tw = tw; this.th = th; this.ctx = ctx;
                var createTex = Fn<CreateTexFn>(dev, 5);
                if (createTex(dev, U32s(cw, ch, 1, 1, 87, 1, 0, 0, 0x20 | 0x8, 0, 0), IntPtr.Zero, out inTex) < 0) return; own.Add(inTex);
                if (createTex(dev, U32s(tw, th, 1, 1, 103, 1, 0, 0, 0x20, 0, 0), IntPtr.Zero, out outTex) < 0) return; own.Add(outTex);
                for (int i = 0; i < RING; i++) { if (createTex(dev, U32s(tw, th, 1, 1, 103, 1, 0, 3, 0, 0x20000, 0), IntPtr.Zero, out stages[i]) < 0) return; own.Add(stages[i]); }
                IntPtr vdev = QI(dev, IID_VideoDevice), venum, inView; vctx = QI(ctx, IID_VideoContext);
                if (vdev != IntPtr.Zero) own.Add(vdev); if (vctx != IntPtr.Zero) own.Add(vctx);
                if (vdev == IntPtr.Zero || vctx == IntPtr.Zero) return;
                if (Fn<VpEnumFn>(vdev, 10)(vdev, U32s(0, fps, 1, cw, ch, fps, 1, tw, th, 0), out venum) < 0) return; own.Add(venum);
                if (Fn<VpFn>(vdev, 4)(vdev, venum, 0, out vp) < 0) return; own.Add(vp);
                if (Fn<VpViewFn>(vdev, 8)(vdev, inTex, venum, U32s(0, 1, 0, 0), out inView) < 0) return; own.Add(inView);
                if (Fn<VpViewFn>(vdev, 9)(vdev, outTex, venum, U32s(1, 0, 0, 0), out outView) < 0) return; own.Add(outView);
                Fn<VpStreamCsFn>(vctx, 28)(vctx, vp, 0, U32s(0));      // Eingang: RGB 0–255
                Fn<VpOutCsFn>(vctx, 15)(vctx, vp, U32s(4 | (1 << 4))); // Ausgang: BT.709, 16–235
                Fn<VpStreamBoolFn>(vctx, 37)(vctx, vp, 0, 0);          // keine "Verbesserungen" vom Treiber
                Marshal.WriteInt32(streams, 0, 1); Marshal.WriteIntPtr(streams, 32, inView);
                copy = Fn<CopyFn>(ctx, 47); copyReg = Fn<CopyRegFn>(ctx, 46); map = Fn<MapFn>(ctx, 14); unmap = Fn<UnmapFn>(ctx, 15);
                blt = Fn<BltFn>(vctx, 53); flush = Fn<FlushFn>(ctx, 111);
                Ready = true;
            }
            public bool Start(IntPtr tex, IntPtr box, long made)
            {
                if (tex != IntPtr.Zero) copyReg(ctx, inTex, 0, 0, 0, 0, tex, 0, box); // ohne Bild: nur messen, wie lange es dauert
                bool ok = blt(vctx, vp, outView, 0, 1, streams) >= 0;
                if (ok) { copy(ctx, stages[head], outTex); born[head] = made; head = (head + 1) % RING; InFlight++; }
                flush(ctx);
                return ok;
            }
            // Nur messen: Ist der Auftrag durch?
            public bool Done()
            {
                if (InFlight == 0) return true;
                int hr = map(ctx, stages[tail], 0, 1, DO_NOT_WAIT, mapped);
                if (hr == STILL_DRAWING) return false;
                if (hr >= 0) unmap(ctx, stages[tail], 0);
                tail = (tail + 1) % RING; InFlight--;
                return true;
            }
            // Ist das älteste Bild fertig? Dann in den Puffer damit
            public bool Take(byte[] buf, out long made)
            {
                made = 0;
                while (InFlight > 0)
                {
                    IntPtr st = stages[tail];
                    int hr = map(ctx, st, 0, 1, DO_NOT_WAIT, mapped);
                    if (hr == STILL_DRAWING) return false;
                    made = born[tail]; tail = (tail + 1) % RING; InFlight--;
                    if (hr < 0) continue;
                    IntPtr p = Marshal.ReadIntPtr(mapped, 0); int pitch = Marshal.ReadInt32(mapped, 8);
                    if (pitch == tw) Marshal.Copy(p, buf, 16, tw * th * 3 / 2);
                    else
                    {
                        for (int r = 0; r < th; r++) Marshal.Copy(p + r * pitch, buf, 16 + r * tw, tw);
                        IntPtr uv = p + pitch * th; int o = 16 + tw * th;
                        for (int r = 0; r < th / 2; r++) Marshal.Copy(uv + r * pitch, buf, o + r * tw, tw);
                    }
                    unmap(ctx, st, 0);
                    return true;
                }
                return false;
            }
            public void Dispose() { for (int i = own.Count - 1; i >= 0; i--) Rel(own[i]); own.Clear(); Marshal.FreeHGlobal(streams); Marshal.FreeHGlobal(mapped); }
        }
    }
}
