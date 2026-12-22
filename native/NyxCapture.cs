// NyxCapture – Bildschirm-Aufnahme über die Grafikkarte (wie Discord/OBS).
// DXGI Desktop Duplication holt das Bild direkt aus der GPU, der Video-Prozessor der Grafikkarte
// verkleinert es und wandelt es in NV12 um. Nur das fertige, kleine Bild geht zur CPU.
// Lastet ein Spiel die Grafikkarte voll aus, übernimmt der schnelle Weg aus NyxCapture.Quick.cs.
//
// Aufruf: NyxCapture.exe <nyx-pid> <x> <y> <zielHöhe|0> <fps> <maus 1|0>
//   x/y: ein Punkt (echte Pixel) auf dem gewünschten Bildschirm
// Ausgabe stdout: Pakete mit 16 Byte Kopf (magic 'NYXF', typ, breite, höhe) + NV12-Bild (typ 0)
//                 typ 1 = "gleiches Bild nochmal" (nichts hat sich geändert, kein Bild dabei)
//                 typ 2 = wie typ 0, aber nur der Mauszeiger hat sich bewegt
// stderr: "OK <breite> <höhe> <hz>" sobald es läuft, sonst "FEHLER ..."
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nyx
{
    static partial class Cap
    {
        // ---------- COM über die vtable ----------
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QIFn(IntPtr s, ref Guid iid, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate uint RelFn(IntPtr s);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int IdxOutFn(IntPtr s, uint i, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int PtrFn(IntPtr s, IntPtr p);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int DupFn(IntPtr s, IntPtr dev, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AcqFn(IntPtr s, uint ms, IntPtr info, out IntPtr res);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ShapeFn(IntPtr s, uint size, IntPtr buf, out uint req, IntPtr info);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int VoidHrFn(IntPtr s);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateTexFn(IntPtr s, IntPtr desc, IntPtr init, out IntPtr tex);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyFn(IntPtr s, IntPtr dst, IntPtr src);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int MapFn(IntPtr s, IntPtr res, uint sub, int type, uint flags, IntPtr mapped);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void UnmapFn(IntPtr s, IntPtr res, uint sub);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int VpEnumFn(IntPtr s, IntPtr desc, out IntPtr en);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int VpFn(IntPtr s, IntPtr en, uint rate, out IntPtr vp);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int VpViewFn(IntPtr s, IntPtr res, IntPtr en, IntPtr desc, out IntPtr view);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void VpOutCsFn(IntPtr s, IntPtr vp, IntPtr cs);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void VpStreamCsFn(IntPtr s, IntPtr vp, uint stream, IntPtr cs);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void VpStreamBoolFn(IntPtr s, IntPtr vp, uint stream, int on);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int BltFn(IntPtr s, IntPtr vp, IntPtr view, uint frame, uint count, IntPtr streams);

        static T Fn<T>(IntPtr obj, int idx) where T : class
        {
            IntPtr vt = Marshal.ReadIntPtr(obj);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vt, idx * IntPtr.Size), typeof(T));
        }
        static IntPtr QI(IntPtr obj, Guid iid) { IntPtr o; int hr = Fn<QIFn>(obj, 0)(obj, ref iid, out o); return hr < 0 ? IntPtr.Zero : o; }
        static void Rel(IntPtr obj) { if (obj != IntPtr.Zero) Fn<RelFn>(obj, 2)(obj); }

        [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr f);
        [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr sw, uint flags, IntPtr levels, uint nLevels, uint sdk, out IntPtr dev, out int level, out IntPtr ctx);
        [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] static extern bool SetPriorityClass(IntPtr h, uint cls);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("gdi32.dll")] static extern int D3DKMTSetProcessSchedulingPriorityClass(IntPtr h, int cls);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int IntFn(IntPtr s, int v);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void FlushFn(IntPtr s);
        static readonly Guid IID_DxgiDevice = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");

        // ---------- Vorrang beim Zocken ----------
        // Spiele lasten Grafikkarte und Prozessor voll aus. Damit der Stream nicht hinten anstehen muss,
        // bekommen die Aufnahme und der Nyx-Grafikprozess (kodiert das Video) Vorrang – wie bei OBS.
        // Beim Beenden wird der Nyx-Grafikprozess wieder auf normal gesetzt.
        static readonly System.Collections.Generic.List<IntPtr> boosted = new System.Collections.Generic.List<IntPtr>();
        static readonly object prioLock = new object();
        static bool restored;
        static string Boost(string pidList)
        {
            string log = "";
            SetPriorityClass(GetCurrentProcess(), 0x80);
            Thread.CurrentThread.Priority = ThreadPriority.Highest;
            log += "selbst=" + D3DKMTSetProcessSchedulingPriorityClass(GetCurrentProcess(), 4).ToString("X");
            foreach (string p in pidList.Split(','))
            {
                int pid; if (!int.TryParse(p, out pid) || pid <= 0) continue;
                IntPtr h = OpenProcess(0x0200 | 0x0400 | 0x1000, false, pid);
                if (h == IntPtr.Zero) { log += " " + pid + "=kein-Zugriff"; continue; }
                int st = D3DKMTSetProcessSchedulingPriorityClass(h, 4);
                log += " " + pid + "=" + st.ToString("X");
                if (st >= 0) { lock (prioLock) boosted.Add(h); } else CloseHandle(h);
            }
            // Alle 2 s erneuern – falls ein anderer Nyx-Helfer beim Beenden den Vorrang zurückgesetzt hat
            new Thread(() => { while (true) { Thread.Sleep(2000); lock (prioLock) { if (restored) return; foreach (IntPtr h in boosted) D3DKMTSetProcessSchedulingPriorityClass(h, 4); } } }) { IsBackground = true }.Start();
            return log;
        }
        static void Restore()
        {
            lock (prioLock)
            {
                if (restored) return; restored = true;
                foreach (IntPtr h in boosted) { D3DKMTSetProcessSchedulingPriorityClass(h, 2); CloseHandle(h); }
                boosted.Clear();
            }
        }

        static readonly Guid IID_Factory1 = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        static readonly Guid IID_Output1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
        static readonly Guid IID_Tex2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
        static readonly Guid IID_VideoDevice = new Guid("10ec4d5b-975a-4689-b9e4-d0aac30fe333");
        static readonly Guid IID_VideoContext = new Guid("61f21c45-3c0e-4a74-9cea-67100d9ad5e4");

        const int WAIT_TIMEOUT = unchecked((int)0x887A0027), ACCESS_LOST = unchecked((int)0x887A0026);

        static void Fail(string msg) { try { Console.Error.WriteLine("FEHLER " + msg); Console.Error.Flush(); } catch { } Environment.Exit(1); }
        static void Check(int hr, string what) { if (hr < 0) Fail(what + " 0x" + hr.ToString("X8")); }

        static IntPtr Mem(int n) { IntPtr p = Marshal.AllocHGlobal(n); for (int i = 0; i < n; i++) Marshal.WriteByte(p, i, 0); return p; }
        static IntPtr U32s(params int[] v) { IntPtr p = Mem(v.Length * 4); for (int i = 0; i < v.Length; i++) Marshal.WriteInt32(p, i * 4, v[i]); return p; }

        static IntPtr device, context, output1, dupl;

        static IntPtr Duplicate()
        {
            IntPtr d; int hr = Fn<DupFn>(output1, 22)(output1, device, out d);
            return hr < 0 ? IntPtr.Zero : d;
        }

        static int Main(string[] args)
        {
            if (args.Length < 6) Fail("Aufruf: NyxCapture <pid> <x> <y> <höhe> <fps> <maus>");
            GameWnd.RealPixels(); // sonst meldet Windows die Lage der Bildschirme mal in echten, mal in skalierten Pixeln
            if (args.Length > 7) return Play(args); // „Play Game by Stream“: nur das Spielfenster, ohne Umweg (NyxCapture.Play.cs)
            int pid = int.Parse(args[0]), px = int.Parse(args[1]), py = int.Parse(args[2]);
            int wantH = int.Parse(args[3]), fps = Math.Max(1, Math.Min(360, int.Parse(args[4])));
            bool drawCursor = args[5] == "1";

            new Thread(() => { try { var s = Console.OpenStandardInput(); var b = new byte[64]; while (s.Read(b, 0, b.Length) > 0) { } } catch { } Restore(); Environment.Exit(0); }) { IsBackground = true }.Start();
            new Thread(() => { try { Process.GetProcessById(pid).WaitForExit(); } catch { } Restore(); Environment.Exit(0); }) { IsBackground = true }.Start();
            timeBeginPeriod(1);
            string prio = Boost(args.Length > 6 ? args[6] : "");

            // ---------- Bildschirm finden ----------
            Guid fid = IID_Factory1; IntPtr factory; Check(CreateDXGIFactory1(ref fid, out factory), "DXGI");
            IntPtr adapter = IntPtr.Zero, output = IntPtr.Zero; int left = 0, top = 0, rot = 0;
            IntPtr desc = Mem(96);
            for (uint a = 0; output == IntPtr.Zero; a++)
            {
                IntPtr ad; if (Fn<IdxOutFn>(factory, 12)(factory, a, out ad) < 0) break;
                for (uint o = 0; ; o++)
                {
                    IntPtr op; if (Fn<IdxOutFn>(ad, 7)(ad, o, out op) < 0) break;
                    Fn<PtrFn>(op, 7)(op, desc);
                    int l = Marshal.ReadInt32(desc, 64), t = Marshal.ReadInt32(desc, 68), r = Marshal.ReadInt32(desc, 72), b = Marshal.ReadInt32(desc, 76);
                    if (px >= l && px < r && py >= t && py < b) { adapter = ad; output = op; left = l; top = t; rot = Marshal.ReadInt32(desc, 84); break; }
                    Rel(op);
                }
                if (output == IntPtr.Zero) Rel(ad);
            }
            if (output == IntPtr.Zero) Fail("Bildschirm nicht gefunden");
            if (rot > 1) Fail("gedrehter Bildschirm");

            int lvl; Check(D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20 | 0x800, IntPtr.Zero, 0, 7, out device, out lvl, out context), "D3D11");
            IntPtr dxgiDev = QI(device, IID_DxgiDevice);
            if (dxgiDev != IntPtr.Zero) { prio += " gpuThread=" + Fn<IntFn>(dxgiDev, 10)(dxgiDev, 7).ToString("X"); Rel(dxgiDev); }
            output1 = QI(output, IID_Output1); if (output1 == IntPtr.Zero) Fail("IDXGIOutput1");
            dupl = Duplicate(); if (dupl == IntPtr.Zero) Fail("Desktop Duplication nicht möglich");
            IntPtr ddesc = Mem(36); Fn<PtrFn>(dupl, 7)(dupl, ddesc);
            int sw = Marshal.ReadInt32(ddesc, 0), sh = Marshal.ReadInt32(ddesc, 4);
            int hzN = Marshal.ReadInt32(ddesc, 8), hzD = Marshal.ReadInt32(ddesc, 12); int hz = hzD > 0 ? (int)Math.Round(hzN / (double)hzD) : 60;
            if (Marshal.ReadInt32(ddesc, 28) > 1) Fail("gedrehter Bildschirm");

            int th = (wantH <= 0 || wantH >= sh) ? sh : wantH; th &= ~1;
            int tw = (th == sh ? sw : (int)Math.Round(sw * th / (double)sh)) & ~1;

            // ---------- Texturen & Video-Prozessor ----------
            var createTex = Fn<CreateTexFn>(device, 5);
            IntPtr inTex, outTex;
            Check(createTex(device, U32s(sw, sh, 1, 1, 87, 1, 0, 0, 0x20 | 0x8, 0, 0), IntPtr.Zero, out inTex), "Textur ein");
            Check(createTex(device, U32s(tw, th, 1, 1, 103, 1, 0, 0, 0x20, 0, 0), IntPtr.Zero, out outTex), "Textur NV12");
            // Mehrere Abhol-Texturen: die Grafikkarte arbeitet am nächsten Bild, während wir das fertige abholen.
            // So wartet die Aufnahme nie auf die Grafikkarte (wichtig, wenn ein Spiel sie voll auslastet).
            const int RING = 3; IntPtr[] stages = new IntPtr[RING];
            for (int i = 0; i < RING; i++) Check(createTex(device, U32s(tw, th, 1, 1, 103, 1, 0, 3, 0, 0x20000, 0), IntPtr.Zero, out stages[i]), "Textur Staging");
            int ringHead = 0, ringTail = 0, inFlight = 0;

            IntPtr vdev = QI(device, IID_VideoDevice), vctx = QI(context, IID_VideoContext);
            if (vdev == IntPtr.Zero || vctx == IntPtr.Zero) Fail("Video-Prozessor fehlt");
            IntPtr venum, vp, inView, outView;
            Check(Fn<VpEnumFn>(vdev, 10)(vdev, U32s(0, fps, 1, sw, sh, fps, 1, tw, th, 0), out venum), "VP-Enum");
            Check(Fn<VpFn>(vdev, 4)(vdev, venum, 0, out vp), "VP");
            Check(Fn<VpViewFn>(vdev, 8)(vdev, inTex, venum, U32s(0, 1, 0, 0), out inView), "VP-Eingang");
            Check(Fn<VpViewFn>(vdev, 9)(vdev, outTex, venum, U32s(1, 0, 0, 0), out outView), "VP-Ausgang");
            Fn<VpStreamCsFn>(vctx, 28)(vctx, vp, 0, U32s(0));                 // Eingang: RGB 0–255
            Fn<VpOutCsFn>(vctx, 15)(vctx, vp, U32s(4 | (1 << 4)));            // Ausgang: BT.709, 16–235
            Fn<VpStreamBoolFn>(vctx, 37)(vctx, vp, 0, 0);                     // keine "Verbesserungen" vom Treiber
            IntPtr streams = Mem(72); Marshal.WriteInt32(streams, 0, 1); Marshal.WriteIntPtr(streams, 32, inView);

            var acquire = Fn<AcqFn>(dupl, 8); var release = Fn<VoidHrFn>(dupl, 14); var shape = Fn<ShapeFn>(dupl, 11);
            var copy = Fn<CopyFn>(context, 47); var map = Fn<MapFn>(context, 14); var unmap = Fn<UnmapFn>(context, 15);
            var blt = Fn<BltFn>(vctx, 53); var flush = Fn<FlushFn>(context, 111);
            const int STILL_DRAWING = unchecked((int)0x887A000A), DO_NOT_WAIT = 0x100000;

            int frameBytes = tw * th * 3 / 2;
            byte[] clean = new byte[frameBytes], outBuf = new byte[16 + frameBytes], rep = new byte[16];
            WriteHead(outBuf, 0, tw, th); WriteHead(rep, 1, tw, th);
            IntPtr info = Mem(48), mapped = Mem(16), shapeInfo = Mem(24);
            byte[] shapeBuf = new byte[0]; int shType = 0, shW = 0, shH = 0, shPitch = 0;
            int curX = 0, curY = 0; bool curVis = false;
            bool haveFrame = false, dirty = false, curMoved = false;

            var stdout = Console.OpenStandardOutput();
            Console.Error.WriteLine("PRIO " + prio);
            Console.Error.WriteLine("OK " + tw + " " + th + " " + hz); Console.Error.Flush();

            var sw0 = Stopwatch.StartNew(); double interval = 1000.0 / fps, next = 0;
            var quick = new Quick(adapter, sw, sh, tw, th, fps); Sender sender = null; byte[] spare = null; bool fresh = false;
            const int SHOW = 0, TRIAL = 1; int[] kind = new int[RING]; double[] born = new double[RING];
            // Auftrag an die Grafikkarte: verkleinern, in NV12 umrechnen, zum Abholen bereitlegen
            Func<int, bool> submit = why =>
            {
                if (blt(vctx, vp, outView, 0, 1, streams) < 0) return false;
                copy(context, stages[ringHead], outTex); kind[ringHead] = why; born[ringHead] = sw0.Elapsed.TotalMilliseconds;
                ringHead = (ringHead + 1) % RING; inFlight++;
                flush(context);
                return true;
            };
            while (true)
            {
                double now = sw0.Elapsed.TotalMilliseconds;
                uint wait = (uint)Math.Max(0, Math.Floor(next - now));
                if (dupl == IntPtr.Zero)
                {
                    Thread.Sleep(50); dupl = Duplicate();
                    if (dupl != IntPtr.Zero)
                    {
                        acquire = Fn<AcqFn>(dupl, 8); release = Fn<VoidHrFn>(dupl, 14); shape = Fn<ShapeFn>(dupl, 11);
                        // Hat ein Spiel die Auflösung gewechselt (z. B. Vollbild mit eigener Auflösung)? Dann den Eingang neu bauen –
                        // sonst passt das neue Bild nicht in die alte Textur, das Kopieren schlägt still fehl und der Stream friert ein.
                        Fn<PtrFn>(dupl, 7)(dupl, ddesc);
                        int nsw = Marshal.ReadInt32(ddesc, 0), nsh = Marshal.ReadInt32(ddesc, 4);
                        if ((nsw != sw || nsh != sh) && nsw > 0 && nsh > 0)
                        {
                            IntPtr nTex = IntPtr.Zero, nEnum = IntPtr.Zero, nVp = IntPtr.Zero, nIn = IntPtr.Zero, nOut = IntPtr.Zero;
                            bool ok = createTex(device, U32s(nsw, nsh, 1, 1, 87, 1, 0, 0, 0x20 | 0x8, 0, 0), IntPtr.Zero, out nTex) >= 0
                                && Fn<VpEnumFn>(vdev, 10)(vdev, U32s(0, fps, 1, nsw, nsh, fps, 1, tw, th, 0), out nEnum) >= 0
                                && Fn<VpFn>(vdev, 4)(vdev, nEnum, 0, out nVp) >= 0
                                && Fn<VpViewFn>(vdev, 8)(vdev, nTex, nEnum, U32s(0, 1, 0, 0), out nIn) >= 0
                                && Fn<VpViewFn>(vdev, 9)(vdev, outTex, nEnum, U32s(1, 0, 0, 0), out nOut) >= 0;
                            if (ok)
                            {
                                Rel(inView); Rel(outView); Rel(vp); Rel(venum); Rel(inTex);
                                inTex = nTex; venum = nEnum; vp = nVp; inView = nIn; outView = nOut; sw = nsw; sh = nsh;
                                Fn<VpStreamCsFn>(vctx, 28)(vctx, vp, 0, U32s(0));
                                Fn<VpOutCsFn>(vctx, 15)(vctx, vp, U32s(4 | (1 << 4)));
                                Fn<VpStreamBoolFn>(vctx, 37)(vctx, vp, 0, 0);
                                Marshal.WriteIntPtr(streams, 32, inView);
                                quick.Size(sw, sh); for (int i = 0; i < RING; i++) if (kind[i] == TRIAL) kind[i] = SHOW;
                                try { Console.Error.WriteLine("NEU " + sw + "x" + sh); Console.Error.Flush(); } catch { }
                            }
                            else
                            {
                                Rel(nOut); Rel(nIn); Rel(nVp); Rel(nEnum); Rel(nTex);
                                Rel(dupl); dupl = IntPtr.Zero; // gleich nochmal versuchen
                            }
                        }
                    }
                }
                else if (quick.On && (quick.Taken || now < next - quick.Lead)) quick.Rest((quick.Taken ? next : next - quick.Lead) - now);
                else
                {
                    if (quick.On) wait = (uint)Math.Max(0, Math.Floor(next - quick.Work - now)); // danach reicht die Zeit für diesen Takt nicht mehr
                    IntPtr res; int hr = acquire(dupl, wait, info, out res);
                    if (hr == ACCESS_LOST) { Rel(dupl); dupl = IntPtr.Zero; }
                    else if (hr >= 0)
                    {
                        if (Marshal.ReadInt64(info, 0) != 0 && res != IntPtr.Zero)
                        {
                            IntPtr tex = QI(res, IID_Tex2D);
                            if (tex != IntPtr.Zero)
                            {
                                if (quick.On && quick.Fetch(tex, clean))
                                {
                                    haveFrame = curMoved = fresh = quick.Taken = true;
                                }
                                else
                                {
                                    copy(context, inTex, tex); dirty = true;
                                    // Soll gewechselt werden? Dann erst ein Bild auf beiden Wegen holen und vergleichen
                                    if (inFlight < RING && quick.TryDue() && quick.Fetch(tex, quick.Test)) { dirty = false; if (!submit(TRIAL)) quick.Judge(null); }
                                }
                                Rel(tex);
                            }
                        }
                        if (Marshal.ReadInt64(info, 8) != 0)
                        {
                            int nx = Marshal.ReadInt32(info, 28), ny = Marshal.ReadInt32(info, 32); bool nv = Marshal.ReadInt32(info, 36) != 0;
                            if (nx != curX || ny != curY || nv != curVis) { curX = nx; curY = ny; curVis = nv; curMoved = true; }
                        }
                        uint need = (uint)Marshal.ReadInt32(info, 44);
                        if (need > 0)
                        {
                            if (shapeBuf.Length < need) shapeBuf = new byte[need];
                            var h = GCHandle.Alloc(shapeBuf, GCHandleType.Pinned); uint req;
                            if (shape(dupl, (uint)shapeBuf.Length, h.AddrOfPinnedObject(), out req, shapeInfo) >= 0)
                            {
                                shType = Marshal.ReadInt32(shapeInfo, 0); shW = Marshal.ReadInt32(shapeInfo, 4); shH = Marshal.ReadInt32(shapeInfo, 8); shPitch = Marshal.ReadInt32(shapeInfo, 12);
                                curMoved = true;
                            }
                            h.Free();
                        }
                        if (res != IntPtr.Zero) Rel(res);
                        release(dupl);
                    }
                    else if (hr != WAIT_TIMEOUT) { Rel(dupl); dupl = IntPtr.Zero; }
                    if (quick.On && sw0.Elapsed.TotalMilliseconds >= next - quick.Work - 1) quick.Taken = true; // nichts Neues für diesen Takt
                }

                now = sw0.Elapsed.TotalMilliseconds;
                if (now < next) continue;
                bool behind = now - next > interval * .5; double tick = next;
                next += interval; if (next < now - interval) { next = now + interval; tick = now; }
                quick.Taken = false;

                if (quick.On) dirty = false;
                if (dirty && inFlight < RING) { dirty = false; submit(SHOW); }
                // fertige Bilder abholen – ohne auf die Grafikkarte zu warten
                while (inFlight > 0)
                {
                    IntPtr st = stages[ringTail];
                    int mh = map(context, st, 0, 1, DO_NOT_WAIT, mapped);
                    if (mh == STILL_DRAWING) break;
                    int why = kind[ringTail];
                    ringTail = (ringTail + 1) % RING; inFlight--;
                    if (mh < 0) { if (why == TRIAL) quick.Judge(null); continue; }
                    if (quick.On) { unmap(context, st, 0); continue; } // inzwischen gewechselt
                    IntPtr pData = Marshal.ReadIntPtr(mapped, 0); int pitch = Marshal.ReadInt32(mapped, 8);
                    if (pitch == tw) Marshal.Copy(pData, clean, 0, frameBytes);
                    else
                    {
                        for (int r = 0; r < th; r++) Marshal.Copy(pData + r * pitch, clean, r * tw, tw);
                        IntPtr uv = pData + pitch * th; int o = tw * th;
                        for (int r = 0; r < th / 2; r++) Marshal.Copy(uv + r * pitch, clean, o + r * tw, tw);
                    }
                    unmap(context, st, 0);
                    haveFrame = curMoved = fresh = true;
                    if (why == TRIAL) quick.Judge(clean);
                }
                if (quick.On) quick.Fast(behind);
                else quick.Slow(inFlight > 0 && now - born[ringTail] > interval * .7); // der Auftrag vom letzten Takt ist noch nicht fertig
                if (!haveFrame) continue;
                try
                {
                    quick.Count(fresh, curMoved);
                    byte[] data = rep;
                    if (curMoved)
                    {
                        data = outBuf; outBuf[4] = (byte)(fresh ? 0 : 2); curMoved = fresh = false;
                        Buffer.BlockCopy(clean, 0, outBuf, 16, frameBytes);
                        if (drawCursor && curVis && shW > 0) DrawCursor(outBuf, 16, tw, th, tw / (double)sw, curX, curY, shapeBuf, shType, shW, shH, shPitch);
                    }
                    Stamp(data, tick);
                    if (quick.On)
                    {
                        if (sender == null) { sender = new Sender(stdout); spare = (byte[])outBuf.Clone(); }
                        sender.Send(data);
                        if (data == outBuf) { outBuf = spare; spare = data; } // das nächste Bild kommt in den anderen Puffer
                    }
                    else
                    {
                        if (sender != null) sender.Wait();
                        stdout.Write(data, 0, data.Length); stdout.Flush();
                    }
                }
                catch { Restore(); return 0; }
            }
        }

        static void WriteHead(byte[] b, int type, int w, int h)
        {
            BitConverter.GetBytes(type).CopyTo(b, 4);
            BitConverter.GetBytes(w).CopyTo(b, 8); BitConverter.GetBytes(h).CopyTo(b, 12);
        }

        // Aufnahmezeit in Mikrosekunden (läuft alle 71 Minuten über, das rechnet Nyx heraus)
        static void Stamp(byte[] b, double ms) { BitConverter.GetBytes(unchecked((uint)(long)(ms * 1000))).CopyTo(b, 0); }

        // Mauszeiger auf der CPU ins NV12-Bild malen (DXGI liefert ihn getrennt vom Bild)
        static void DrawCursor(byte[] f, int off, int w, int h, double s, int cx, int cy, byte[] sh, int type, int sw, int shh, int pitch)
        {
            int realH = type == 1 ? shh / 2 : shh;
            int dw = Math.Max(1, (int)Math.Round(sw * s)), dh = Math.Max(1, (int)Math.Round(realH * s));
            int x0 = (int)Math.Round(cx * s), y0 = (int)Math.Round(cy * s);
            int uvOff = off + w * h;
            for (int dy = 0; dy < dh; dy++)
            {
                int y = y0 + dy; if (y < 0 || y >= h) continue;
                int sy = Math.Min(realH - 1, (int)(dy / s));
                for (int dx = 0; dx < dw; dx++)
                {
                    int x = x0 + dx; if (x < 0 || x >= w) continue;
                    int sx = Math.Min(sw - 1, (int)(dx / s));
                    int r, g, b, a; int yi = off + y * w + x;
                    if (type == 1)
                    {
                        int and = (sh[sy * pitch + sx / 8] >> (7 - sx % 8)) & 1, xor = (sh[(sy + realH) * pitch + sx / 8] >> (7 - sx % 8)) & 1;
                        if (and == 1 && xor == 0) continue;
                        int v = and == 0 ? (xor == 1 ? 255 : 0) : (f[yi] > 128 ? 0 : 255);
                        r = g = b = v; a = 255;
                    }
                    else
                    {
                        int p = sy * pitch + sx * 4; b = sh[p]; g = sh[p + 1]; r = sh[p + 2]; a = sh[p + 3];
                        if (type == 4) { if (a == 0) a = 255; else { if (r == 0 && g == 0 && b == 0) continue; int v = f[yi] > 128 ? 0 : 255; r = g = b = v; a = 255; } }
                        if (a == 0) continue;
                    }
                    int Y = 16 + (int)(0.1826 * r + 0.6142 * g + 0.0620 * b);
                    f[yi] = (byte)((f[yi] * (255 - a) + Y * a) / 255);
                    if ((x & 1) == 0 && (y & 1) == 0)
                    {
                        int ui = uvOff + (y / 2) * w + x;
                        int U = 128 + (int)(-0.1006 * r - 0.3386 * g + 0.4392 * b), V = 128 + (int)(0.4392 * r - 0.3989 * g - 0.0403 * b);
                        f[ui] = (byte)((f[ui] * (255 - a) + U * a) / 255); f[ui + 1] = (byte)((f[ui + 1] * (255 - a) + V * a) / 255);
                    }
                }
            }
        }
    }
}
