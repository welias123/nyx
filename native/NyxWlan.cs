// NyxWlan – hält das WLAN während eines Anrufs ruhig.
// Windows sucht im WLAN zwischendurch immer wieder nach anderen Netzen. Dabei hängt die Verbindung kurz, und im Anruf springt der Ping.
// Für Anrufe und Streams gibt es in Windows darum den „Medien-Streaming-Modus“ (Moonlight nutzt ihn auch): Der Treiber hält diese Suche klein.
// Er gilt nur, solange dieses Programm läuft. Danach stellt Windows ihn von selbst zurück, dauerhaft geändert wird nichts.
//
// Aufruf: NyxWlan.exe <nyx-pid>
// stdout: "WLAN 1" = so viele WLAN-Verbindungen laufen jetzt ruhig, "WLAN -" = hier gibt es kein WLAN (dann beendet es sich)
// Ende: stdin geht zu oder Nyx ist weg
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nyx
{
    static class Wlan
    {
        [DllImport("wlanapi.dll")] static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);
        [DllImport("wlanapi.dll")] static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);
        [DllImport("wlanapi.dll")] static extern uint WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr list);
        [DllImport("wlanapi.dll")] static extern uint WlanSetInterface(IntPtr handle, ref Guid card, int opcode, uint size, ref int value, IntPtr reserved);
        [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr memory);
        const int MEDIA_STREAMING_MODE = 3, CONNECTED = 1;
        // WLAN_INTERFACE_INFO: Kennung (16 Bytes), Name (256 Zeichen), Zustand (4 Bytes). Davor zwei Zahlen: Anzahl und Index
        const int HEADER = 8, STATE_AT = 16 + 512, ENTRY = STATE_AT + 4;

        // Alle verbundenen WLAN-Karten in den ruhigen Modus. Ergebnis: wie viele, -1 = keine WLAN-Karte da
        static int Calm(IntPtr handle)
        {
            IntPtr list;
            if (WlanEnumInterfaces(handle, IntPtr.Zero, out list) != 0) return -1;
            try
            {
                int n = Marshal.ReadInt32(list), done = 0;
                if (n < 1) return -1;
                for (int i = 0; i < n; i++)
                {
                    IntPtr entry = IntPtr.Add(list, HEADER + i * ENTRY);
                    if (Marshal.ReadInt32(entry, STATE_AT) != CONNECTED) continue;
                    var card = (Guid)Marshal.PtrToStructure(entry, typeof(Guid));
                    int on = 1;
                    if (WlanSetInterface(handle, ref card, MEDIA_STREAMING_MODE, 4, ref on, IntPtr.Zero) == 0) done++;
                }
                return done;
            }
            finally { WlanFreeMemory(list); }
        }

        static int Main(string[] args)
        {
            int pid;
            Process nyx = null;
            if (args.Length > 0 && int.TryParse(args[0], out pid)) { try { nyx = Process.GetProcessById(pid); } catch { return 0; } }
            uint version;
            IntPtr handle = IntPtr.Zero;
            try { if (WlanOpenHandle(2, IntPtr.Zero, out version, out handle) != 0) handle = IntPtr.Zero; }
            catch (DllNotFoundException) { }
            if (handle == IntPtr.Zero) { Console.WriteLine("WLAN -"); return 0; }

            var end = new ManualResetEvent(false);
            new Thread(() => { try { while (Console.In.Read() >= 0) { } } catch { } end.Set(); }) { IsBackground = true }.Start();
            int last = -2;
            while (true)
            {
                int n = Calm(handle); // alle 30 Sekunden: Verbindet sich das WLAN neu, soll es wieder gelten
                if (n != last) { last = n; Console.WriteLine("WLAN " + (n < 0 ? "-" : n.ToString())); }
                if (n < 0 || end.WaitOne(30000) || (nyx != null && nyx.HasExited)) break;
            }
            WlanCloseHandle(handle, IntPtr.Zero); // damit ist auch der ruhige Modus wieder aus
            return 0;
        }
    }
}
