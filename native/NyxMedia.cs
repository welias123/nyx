// NyxMedia – liest aus Windows, welches Lied gerade läuft (für „Hört gerade“).
// Funktioniert mit allem, was Windows' Medien-Steuerung nutzt: Spotify, YouTube/Browser, Apple Music, Deezer, Tidal …
// Kein Login, keine Internetverbindung – nur die Infos, die Windows auch im Lautstärke-Popup zeigt.
//
// Aufruf: NyxMedia.exe <nyx-pid>
// stdout: bei jeder Änderung eine Zeile JSON {"title","artist","app","playing","pos","dur"} oder {"none":true}
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Media.Control;

namespace Nyx
{
    static class Media
    {
        static string Esc(string s)
        {
            if (s == null) return "";
            var b = new StringBuilder();
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') { b.Append('\\'); b.Append(c); }
                else if (c < 32) b.Append(' ');
                else b.Append(c);
            }
            return b.ToString();
        }

        // WinRT-Aufruf abwarten, ohne Zusatzbibliotheken (die bräuchten ein Windows-SDK zum Bauen)
        static T Wait<T>(IAsyncOperation<T> op)
        {
            for (int i = 0; i < 400 && op.Status == AsyncStatus.Started; i++) Thread.Sleep(5);
            if (op.Status != AsyncStatus.Completed) throw new Exception("WinRT " + op.Status);
            return op.GetResults();
        }

        static int Main(string[] args)
        {
            int parent = 0;
            if (args.Length > 0) int.TryParse(args[0], out parent);
            if (parent > 0) new Thread(() => { try { Process.GetProcessById(parent).WaitForExit(); } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal; } catch { }

            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            GlobalSystemMediaTransportControlsSessionManager mgr = null;
            string last = null;
            DateTime lastSent = DateTime.MinValue;
            while (true)
            {
                string line;
                try
                {
                    if (mgr == null) mgr = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
                    // Lieber die Quelle, die gerade wirklich spielt – sonst die, die Windows als aktuell sieht
                    GlobalSystemMediaTransportControlsSession pick = null;
                    foreach (var s in mgr.GetSessions())
                    {
                        var app = (s.SourceAppUserModelId ?? "").ToLowerInvariant();
                        if (app.Contains("nyx")) continue; // Nyx Music meldet sich selbst
                        var pb = s.GetPlaybackInfo();
                        if (pb != null && pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing) { pick = s; break; }
                    }
                    if (pick == null) line = "{\"none\":true}";
                    else
                    {
                        var props = Wait(pick.TryGetMediaPropertiesAsync());
                        var tl = pick.GetTimelineProperties();
                        double pos = tl != null ? tl.Position.TotalSeconds : 0, dur = tl != null ? (tl.EndTime - tl.StartTime).TotalSeconds : 0;
                        string artist = props.Artist;
                        if (string.IsNullOrEmpty(artist)) artist = props.AlbumArtist;
                        line = "{\"title\":\"" + Esc(props.Title) + "\",\"artist\":\"" + Esc(artist) + "\",\"album\":\"" + Esc(props.AlbumTitle)
                            + "\",\"app\":\"" + Esc(pick.SourceAppUserModelId) + "\",\"playing\":true,\"pos\":" + ((int)pos) + ",\"dur\":" + ((int)dur) + "}";
                    }
                }
                catch (Exception)
                {
                    mgr = null;
                    line = "{\"none\":true}";
                }
                // Nur bei Änderung melden (Position zählt nicht als Änderung) – plus alle 60 s ein Lebenszeichen
                string key = System.Text.RegularExpressions.Regex.Replace(line, ",\"pos\":\\d+", "");
                if (key != last || (DateTime.UtcNow - lastSent).TotalSeconds > 60)
                {
                    last = key; lastSent = DateTime.UtcNow;
                    try { stdout.WriteLine(line); } catch { return 0; }
                }
                Thread.Sleep(2500);
            }
        }
    }
}
