// NyxAudio.exe – nimmt den PC-Sound auf, aber OHNE den Ton von Nyx selbst.
// So hört dein Freund im Stream zwar dein Spiel, aber nicht seine eigene Stimme zurück (kein Echo).
// Nutzt Windows "Process Loopback" (ab Windows 10 Version 2004): alles außer dem Prozessbaum von Nyx.
//
// Aufruf:  NyxAudio.exe <PID von Nyx>
// Ausgabe: stdout = rohes PCM, 48000 Hz, 2 Kanäle, 16 Bit (little endian)
//          stderr = "OK" sobald die Aufnahme läuft, sonst Fehlertext
// Beendet sich, wenn stdin geschlossen wird (Nyx beendet) oder Nyx nicht mehr läuft.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace NyxAudio
{
    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler
    {
        void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op);
    }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation
    {
        void GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long def, out long min);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService([MarshalAs(UnmanagedType.LPStruct)] Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    class Completion : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public int Result = -1;
        public object Client;
        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            try { op.GetActivateResult(out Result, out Client); }
            catch (Exception e) { Result = Marshal.GetHRForException(e); }
            Done.Set();
        }
    }

    static class Program
    {
        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
        static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path,
            [MarshalAs(UnmanagedType.LPStruct)] Guid riid, IntPtr activationParams,
            IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation op);

        const uint LOOPBACK = 0x00020000, EVENTCALLBACK = 0x00040000, AUTOCONVERTPCM = 0x80000000, SRC_DEFAULT_QUALITY = 0x08000000;
        const uint SILENT = 0x2;
        const int RATE = 48000, CHANNELS = 2, BITS = 16, BLOCK = CHANNELS * BITS / 8;

        static void Fail(string msg) { try { Console.Error.WriteLine("FEHLER " + msg); Console.Error.Flush(); } catch { } Environment.Exit(1); }
        static void Check(int hr, string what) { if (hr < 0) Fail(what + " 0x" + hr.ToString("X8")); }

        [MTAThread]
        static int Main(string[] args)
        {
            int pid;
            if (args.Length < 1 || !int.TryParse(args[0], out pid)) { Fail("PID fehlt"); return 1; }

            // Beenden, wenn Nyx weg ist oder stdin geschlossen wird
            new Thread(() => { try { var s = Console.OpenStandardInput(); var b = new byte[64]; while (s.Read(b, 0, b.Length) > 0) { } } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();
            new Thread(() => { try { Process.GetProcessById(pid).WaitForExit(); } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();

            // Mit zweiter PID („Play Game by Stream“): NUR den Ton von diesem Spiel statt den ganzen PC-Ton
            int game = 0;
            if (args.Length > 1) int.TryParse(args[1], out game);

            // AUDIOCLIENT_ACTIVATION_PARAMS { type = PROCESS_LOOPBACK (1), { TargetProcessId, mode = INCLUDE (0) / EXCLUDE_TARGET_PROCESS_TREE (1) } }
            IntPtr prm = Marshal.AllocHGlobal(12);
            Marshal.WriteInt32(prm, 0, 1);
            Marshal.WriteInt32(prm, 4, game > 0 ? game : pid);
            Marshal.WriteInt32(prm, 8, game > 0 ? 0 : 1);
            // PROPVARIANT mit VT_BLOB (65): vt @0, cbSize @8, pBlobData @8+Zeigergröße
            IntPtr pv = Marshal.AllocHGlobal(24);
            for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
            Marshal.WriteInt16(pv, 0, 65);
            Marshal.WriteInt32(pv, 8, 12);
            Marshal.WriteIntPtr(pv, IntPtr.Size == 8 ? 16 : 12, prm);

            var done = new Completion();
            IActivateAudioInterfaceAsyncOperation op;
            try { ActivateAudioInterfaceAsync("VAD\\Process_Loopback", typeof(IAudioClient).GUID, pv, done, out op); }
            catch (Exception e) { Fail("Aktivieren (Windows zu alt?) " + e.Message); return 1; }
            if (!done.Done.WaitOne(5000)) Fail("Aktivieren: Zeitüberschreitung");
            Check(done.Result, "Aktivieren");
            var client = (IAudioClient)done.Client;

            // Gewünschtes Format: 48 kHz, Stereo, 16 Bit PCM (Windows wandelt automatisch um)
            IntPtr fmt = Marshal.AllocHGlobal(18);
            Marshal.WriteInt16(fmt, 0, 1);                 // WAVE_FORMAT_PCM
            Marshal.WriteInt16(fmt, 2, CHANNELS);
            Marshal.WriteInt32(fmt, 4, RATE);
            Marshal.WriteInt32(fmt, 8, RATE * BLOCK);
            Marshal.WriteInt16(fmt, 12, BLOCK);
            Marshal.WriteInt16(fmt, 14, BITS);
            Marshal.WriteInt16(fmt, 16, 0);

            Check(client.Initialize(0, LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, 200000, 0, fmt, IntPtr.Zero), "Initialize");
            var ev = new AutoResetEvent(false);
            Check(client.SetEventHandle(ev.SafeWaitHandle.DangerousGetHandle()), "SetEventHandle");
            object svc;
            Check(client.GetService(typeof(IAudioCaptureClient).GUID, out svc), "GetService");
            var cap = (IAudioCaptureClient)svc;
            Check(client.Start(), "Start");

            var stdout = Console.OpenStandardOutput();
            Console.Error.WriteLine("OK"); Console.Error.Flush();

            var buf = new byte[RATE * BLOCK]; // 1 Sekunde Platz
            while (true)
            {
                ev.WaitOne(100);
                uint next;
                while (cap.GetNextPacketSize(out next) >= 0 && next > 0)
                {
                    IntPtr data; uint frames, flags; ulong p1, p2;
                    if (cap.GetBuffer(out data, out frames, out flags, out p1, out p2) < 0) break;
                    int bytes = (int)frames * BLOCK;
                    if (bytes > buf.Length) buf = new byte[bytes];
                    if ((flags & SILENT) != 0) Array.Clear(buf, 0, bytes);
                    else Marshal.Copy(data, buf, 0, bytes);
                    cap.ReleaseBuffer(frames);
                    try { stdout.Write(buf, 0, bytes); stdout.Flush(); }
                    catch { return 0; } // Nyx hat die Leitung geschlossen
                }
            }
        }
    }
}
