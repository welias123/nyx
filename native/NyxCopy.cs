// Bilder holen, auch wenn ein Spiel die Grafikkarte zu 100 % auslastet.
//
// Windows gibt dem Spiel im Vordergrund Vorrang: Jeder andere 3D-Auftrag (auch Verkleinern oder Umrechnen) wartet dann 50–100 ms.
// Die Kopier-Einheit der Grafikkarte ist davon getrennt und fast immer frei. Darum:
//   FastCopy  holt das Bild über eine Kopier-Warteschlange (Direct3D 12) in den Arbeitsspeicher, das dauert rund 1 ms
//   Shrink    verkleinert es dort auf ein paar Prozessor-Kernen und rechnet es in NV12 um
// Geht das auf einem PC nicht, nimmt NyxCapture.Play.cs den Weg über den Video-Prozessor.
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nyx
{
    sealed class FastCopy : IDisposable
    {
        [DllImport("d3d12.dll")] static extern int D3D12CreateDevice(IntPtr adapter, int level, ref Guid iid, out IntPtr dev);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QiFn(IntPtr s, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate uint RelFn(IntPtr s);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QueueFn(IntPtr s, IntPtr desc, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AllocFn(IntPtr s, int type, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ListFn(IntPtr s, uint node, int type, IntPtr alloc, IntPtr state, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ResFn(IntPtr s, IntPtr heap, int flags, IntPtr desc, int state, IntPtr clear, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int FenceFn(IntPtr s, ulong init, int flags, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int OpenFn(IntPtr s, IntPtr handle, ref Guid g, out IntPtr o);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int HrFn(IntPtr s);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ResetFn(IntPtr s, IntPtr alloc, IntPtr state);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyTexFn(IntPtr s, IntPtr dst, uint x, uint y, uint z, IntPtr src, IntPtr box);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void ExecFn(IntPtr s, uint n, IntPtr lists);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int SignalFn(IntPtr s, IntPtr fence, ulong value);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate ulong DoneFn(IntPtr s);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EventFn(IntPtr s, ulong value, IntPtr ev);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int MapFn(IntPtr s, uint sub, IntPtr range, out IntPtr p);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ShareFn(IntPtr s, IntPtr attr, uint access, IntPtr name, out IntPtr handle);

        static Guid DEVICE = new Guid("189819f1-1db6-4b57-be54-1821339b85f7"), QUEUE = new Guid("0ec870a6-5d7e-4c22-8cfc-5baae07616ed"),
            ALLOC = new Guid("6102dee4-af59-4b09-b999-b44d73f09b24"), LIST = new Guid("5b160d0f-ac1b-4185-8ba8-b3ae42a5a455"),
            FENCE = new Guid("0a753dcf-c4d8-4b91-adf6-be5a60d95a76"), RESOURCE = new Guid("696442be-a72e-4059-bc79-5b5c98040fad"),
            DXGI_RESOURCE1 = new Guid("30961379-4609-4a41-998e-54fe567ee0c1");
        const int COPY = 3, HIGH = 100, READBACK = 3, COPY_DEST = 0x400, BGRA = 87;

        static T Fn<T>(IntPtr o, int i) { return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), i * IntPtr.Size), typeof(T)); }
        static IntPtr Mem(int n) { IntPtr p = Marshal.AllocHGlobal(n); for (int i = 0; i < n; i++) Marshal.WriteByte(p, i, 0); return p; }

        public readonly string Error;   // null = bereit
        public readonly int Pitch;      // Bytes pro Zeile
        public IntPtr Data;             // das zuletzt geholte Bild (BGRA)

        IntPtr dev, queue, alloc, list, fence, src, lists;
        readonly IntPtr[] buffer, dst, all; // mehrere Zielpuffer: Während eins umgerechnet wird, kommt schon das nächste Bild (nur beim Spielen)
        ulong tick; bool stuck;
        readonly AutoResetEvent ready = new AutoResetEvent(false);
        readonly HrFn allocReset, close; readonly ResetFn reset; readonly CopyTexFn copy; readonly ExecFn exec; readonly SignalFn signal; readonly DoneFn done; readonly EventFn notify; readonly OpenFn open;

        public FastCopy(IntPtr adapter, int w, int h, int slots = 1)
        {
            Pitch = (w * 4 + 255) & ~255;
            buffer = new IntPtr[slots]; dst = new IntPtr[slots]; all = new IntPtr[slots];
            Guid g = DEVICE; int hr = D3D12CreateDevice(adapter, 0xb000, ref g, out dev);
            if (hr < 0) { Error = "Direct3D 12 0x" + hr.ToString("X8"); return; }
            IntPtr d = Mem(16); Marshal.WriteInt32(d, 0, COPY); Marshal.WriteInt32(d, 4, HIGH);
            g = QUEUE; hr = Fn<QueueFn>(dev, 8)(dev, d, ref g, out queue); Marshal.FreeHGlobal(d);
            if (hr < 0) { Error = "Warteschlange 0x" + hr.ToString("X8"); return; }
            g = ALLOC; if ((hr = Fn<AllocFn>(dev, 9)(dev, COPY, ref g, out alloc)) < 0) { Error = "Speicher 0x" + hr.ToString("X8"); return; }
            g = LIST; if ((hr = Fn<ListFn>(dev, 12)(dev, 0, COPY, alloc, IntPtr.Zero, ref g, out list)) < 0) { Error = "Liste 0x" + hr.ToString("X8"); return; }
            g = FENCE; if ((hr = Fn<FenceFn>(dev, 36)(dev, 0, 0, ref g, out fence)) < 0) { Error = "Fertig-Meldung 0x" + hr.ToString("X8"); return; }

            // Zielpuffer im Arbeitsspeicher (D3D12_HEAP_PROPERTIES, D3D12_RESOURCE_DESC)
            IntPtr heap = Mem(20), rd = Mem(56);
            Marshal.WriteInt32(heap, 0, READBACK);
            Marshal.WriteInt32(rd, 0, 1); Marshal.WriteInt64(rd, 16, (long)Pitch * h); Marshal.WriteInt32(rd, 24, 1);
            Marshal.WriteInt16(rd, 28, 1); Marshal.WriteInt16(rd, 30, 1); Marshal.WriteInt32(rd, 36, 1); Marshal.WriteInt32(rd, 44, 1);
            for (int i = 0; i < slots && hr >= 0; i++)
            {
                g = RESOURCE; hr = Fn<ResFn>(dev, 27)(dev, heap, 0, rd, COPY_DEST, IntPtr.Zero, ref g, out buffer[i]);
                if (hr < 0 || (hr = Fn<MapFn>(buffer[i], 8)(buffer[i], 0, IntPtr.Zero, out all[i])) < 0) break;
                // D3D12_TEXTURE_COPY_LOCATION: Ziel = Puffer mit fester Zeilenlänge, Quelle = Bildschirm-Bild
                IntPtr t = dst[i] = Mem(48); Marshal.WriteIntPtr(t, 0, buffer[i]); Marshal.WriteInt32(t, 8, 1);
                Marshal.WriteInt32(t, 24, BGRA); Marshal.WriteInt32(t, 28, w); Marshal.WriteInt32(t, 32, h); Marshal.WriteInt32(t, 36, 1); Marshal.WriteInt32(t, 40, Pitch);
            }
            Marshal.FreeHGlobal(heap); Marshal.FreeHGlobal(rd);
            if (hr < 0) { Error = "Puffer 0x" + hr.ToString("X8"); return; }
            Data = all[0];
            src = Mem(48); lists = Mem(8); Marshal.WriteIntPtr(lists, 0, list);

            allocReset = Fn<HrFn>(alloc, 8); close = Fn<HrFn>(list, 9); reset = Fn<ResetFn>(list, 10); copy = Fn<CopyTexFn>(list, 16);
            exec = Fn<ExecFn>(queue, 10); signal = Fn<SignalFn>(queue, 14); done = Fn<DoneFn>(fence, 8); notify = Fn<EventFn>(fence, 9); open = Fn<OpenFn>(dev, 32);
            if ((hr = close(list)) < 0) Error = "Liste zu 0x" + hr.ToString("X8");
        }

        // Ausschnitt vom Bildschirm-Bild holen und warten, bis er da ist. false = dieser Weg geht hier nicht.
        public IntPtr At(int slot) { return all[slot]; }
        public bool Get(IntPtr tex, IntPtr box, int maxMs, int slot = 0)
        {
            Guid g = DXGI_RESOURCE1; IntPtr shared, handle, res;
            if (Fn<QiFn>(tex, 0)(tex, ref g, out shared) < 0) return false;
            int hr = Fn<ShareFn>(shared, 13)(shared, IntPtr.Zero, 0x80000000, IntPtr.Zero, out handle);
            Fn<RelFn>(shared, 2)(shared);
            if (hr < 0) return false;
            g = RESOURCE; hr = open(dev, handle, ref g, out res); CloseHandle(handle);
            if (hr < 0) return false;
            allocReset(alloc); reset(list, alloc, IntPtr.Zero);
            Marshal.WriteIntPtr(src, 0, res);
            copy(list, dst[slot], 0, 0, 0, src, box);
            bool ok = close(list) >= 0;
            if (ok)
            {
                exec(queue, 1, lists); signal(queue, fence, ++tick);
                if (done(fence) < tick) { notify(fence, tick, ready.SafeWaitHandle.DangerousGetHandle()); ready.WaitOne(maxMs); }
                ulong at = done(fence);
                stuck = at < tick;
                ok = !stuck && at != ulong.MaxValue; // MaxValue: Grafikkarte wurde zurückgesetzt
            }
            if (!stuck) Fn<RelFn>(res, 2)(res);
            return ok;
        }

        public void Dispose()
        {
            if (stuck) return; // die Grafikkarte arbeitet vielleicht noch damit
            foreach (IntPtr o in buffer) if (o != IntPtr.Zero) Fn<RelFn>(o, 2)(o);
            foreach (IntPtr o in new[] { fence, list, alloc, queue, dev }) if (o != IntPtr.Zero) Fn<RelFn>(o, 2)(o);
            foreach (IntPtr p in dst) if (p != IntPtr.Zero) Marshal.FreeHGlobal(p);
            foreach (IntPtr p in new[] { src, lists }) if (p != IntPtr.Zero) Marshal.FreeHGlobal(p);
            for (int i = 0; i < all.Length; i++) buffer[i] = dst[i] = all[i] = IntPtr.Zero;
            fence = list = alloc = queue = dev = src = lists = Data = IntPtr.Zero;
            ready.Close();
        }
    }

    // BGRA → NV12 (BT.709, 16–235), dabei stufenlos verkleinert. Gerechnet wird in 64-Bit-Zahlen mit drei Farben nebeneinander:
    // Bit 0–15 Blau, 16–31 Rot, 32–47 Grün. So reicht eine Multiplikation für alle drei.
    sealed unsafe class Shrink : IDisposable
    {
        const ulong MASK = 0x000000FF00FF00FF, HALF = 0x0000008000800080, TWO = 0x0000000200020002;
        const ulong LUMA = (157UL << 16) | (47UL << 32) | (16UL << 48), LUMA0 = 4224UL << 48; // 157 Grün + 47 Rot + 16 Blau, plus 16 und Rundung
        const int STRIP = 48; // so viele Zeilen nimmt sich ein Kern auf einmal

        readonly int sw, sh, tw, th; readonly bool same, half; readonly int[] left; readonly ulong[] part;
        readonly Thread[] crew; readonly AutoResetEvent[] go; readonly ManualResetEvent finished = new ManualResetEvent(false);
        byte* from, to; int pitch, next, open; volatile bool quit;

        public Shrink(int sw, int sh, int tw, int th)
        {
            this.sw = sw; this.sh = sh; this.tw = tw; this.th = th;
            same = sw == tw && sh == th; half = sw == tw * 2 && sh == th * 2;
            left = new int[tw]; part = new ulong[tw];
            for (int x = 0; x < tw; x++) { int w; left[x] = Spot(x, sw, tw, out w); part[x] = (ulong)w; }
            crew = new Thread[Math.Min(3, Math.Max(0, Environment.ProcessorCount / 3 - 1))]; go = new AutoResetEvent[crew.Length];
            for (int i = 0; i < crew.Length; i++)
            {
                var g = go[i] = new AutoResetEvent(false);
                crew[i] = new Thread(() => { while (true) { g.WaitOne(); if (quit) return; Work(); } }) { IsBackground = true, Priority = ThreadPriority.Highest };
                crew[i].Start();
            }
        }

        // Wo liegt Ziel-Punkt i in der Quelle? Linker Nachbar und Anteil vom rechten (0–256)
        static int Spot(int i, int from, int to, out int w)
        {
            double p = Math.Max(0, Math.Min(from - 1, (i + .5) * from / to - .5)); int l = Math.Min((int)p, Math.Max(0, from - 2));
            w = (int)Math.Round((p - l) * 256); return l;
        }

        public void Run(IntPtr src, int pitch, byte* dst)
        {
            from = (byte*)src; to = dst; this.pitch = pitch;
            finished.Reset(); open = (th + STRIP - 1) / STRIP;
            Interlocked.Exchange(ref next, 0); // ab hier dürfen Streifen geholt werden, auch von einem verspäteten Kern. Darum ganz zuletzt
            foreach (var g in go) g.Set();
            Work();
            finished.WaitOne();
        }

        // Jeder Kern holt sich Streifen, bis keiner mehr da ist. Hängt ein Kern (das Spiel braucht ihn), machen die anderen weiter.
        void Work()
        {
            while (true)
            {
                int i = Interlocked.Increment(ref next) - 1, y = i * STRIP;
                if (i < 0 || y >= th) return;
                Strip(y, Math.Min(th, y + STRIP));
                if (Interlocked.Decrement(ref open) == 0) finished.Set();
            }
        }

        void Strip(int y0, int y1)
        {
            ulong* mem = stackalloc ulong[tw * 4]; ulong* a = mem, b = mem + tw; ulong* ra = mem + tw * 2, rb = mem + tw * 3; int ia = -1, ib = -1;
            for (int y = y0; y < y1; y += 2)
            {
                for (int k = 0; k < 2; k++)
                {
                    ulong* o = k == 0 ? a : b; byte* luma = to + (y + k) * tw;
                    if (same) Same((uint*)(from + (long)(y + k) * pitch), o, luma);
                    else if (half) Half((uint*)(from + (long)(y + k) * 2 * pitch), o, luma);
                    else
                    {
                        int w, r = Spot(y + k, sh, th, out w), r2 = Math.Min(sh - 1, r + 1);
                        if (ia != r) { if (ib == r) { var t = ra; ra = rb; rb = t; ib = ia; } else Across((uint*)(from + (long)r * pitch), ra); ia = r; }
                        if (ib != r2) { Across((uint*)(from + (long)r2 * pitch), rb); ib = r2; }
                        Down(ra, rb, (ulong)w, o, luma);
                    }
                }
                byte* uv = to + tw * th + (y >> 1) * tw;
                for (int x = 0; x < tw; x += 2)
                {
                    ulong s = a[x] + a[x + 1] + b[x] + b[x + 1];
                    int cb = (int)(s & 0xFFFF), cr = (int)((s >> 16) & 0xFFFF), cg = (int)(s >> 32);
                    uv[x] = (byte)((112 * cb - 26 * cr - 86 * cg + 131584) >> 10);
                    uv[x + 1] = (byte)((112 * cr - 102 * cg - 10 * cb + 131584) >> 10);
                }
            }
        }

        void Same(uint* s, ulong* o, byte* luma)
        {
            for (int x = 0; x < tw; x++) { ulong p = s[x]; p = (p & 0x00FF00FF) | ((p & 0xFF00) << 24); o[x] = p; luma[x] = (byte)((p * LUMA + LUMA0) >> 56); }
        }
        void Half(uint* s, ulong* o, byte* luma)
        {
            uint* s2 = (uint*)((byte*)s + pitch);
            for (int x = 0; x < tw; x++)
            {
                ulong p = *(ulong*)(s + x * 2), q = *(ulong*)(s2 + x * 2);
                ulong rb = (p & 0x00FF00FF00FF00FF) + (q & 0x00FF00FF00FF00FF), g = ((p >> 8) & 0x000000FF000000FF) + ((q >> 8) & 0x000000FF000000FF);
                p = (uint)(rb + (rb >> 32)) | ((ulong)(uint)(g + (g >> 32)) << 32);
                p = ((p + TWO) >> 2) & MASK; o[x] = p; luma[x] = (byte)((p * LUMA + LUMA0) >> 56);
            }
        }
        void Across(uint* s, ulong* o)
        {
            fixed (int* l = left) fixed (ulong* w = part)
                for (int x = 0; x < tw; x++)
                {
                    uint* q = s + l[x]; ulong p0 = q[0], p1 = q[1], f = w[x];
                    p0 = (p0 & 0x00FF00FF) | ((p0 & 0xFF00) << 24); p1 = (p1 & 0x00FF00FF) | ((p1 & 0xFF00) << 24);
                    o[x] = ((p0 * (256 - f) + p1 * f + HALF) >> 8) & MASK;
                }
        }
        void Down(ulong* a, ulong* b, ulong f, ulong* o, byte* luma)
        {
            ulong e = 256 - f;
            for (int x = 0; x < tw; x++) { ulong p = ((a[x] * e + b[x] * f + HALF) >> 8) & MASK; o[x] = p; luma[x] = (byte)((p * LUMA + LUMA0) >> 56); }
        }

        public void Dispose() { quit = true; foreach (var g in go) g.Set(); }
    }
}
