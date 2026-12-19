using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace RigPulseLauncher
{
    internal static class Program
    {
        private const int Port = 4780;
        private static readonly string BaseUrl = "http://127.0.0.1:" + Port;

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string rootDir = FindProjectRoot(AppDomain.CurrentDomain.BaseDirectory);
            if (rootDir == null)
            {
                MessageBox.Show(
                    "Could not find RigPulse server files (server\\index.mjs).\nKeep RigPulse.exe inside the RigPulse folder (or launch it via a shortcut).",
                    "RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string serverScript = Path.Combine(rootDir, "server", "index.mjs");
            string distIndex = Path.Combine(rootDir, "dist", "index.html");
            if (!File.Exists(distIndex))
            {
                MessageBox.Show(
                    "Frontend build (dist\\index.html) is missing.\nRun 'npm.cmd run build' inside the RigPulse folder first.",
                    "RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            string nodeExe = FindNodeExe();
            if (nodeExe == null)
            {
                MessageBox.Show(
                    "Node.js (node.exe) was not found in PATH or C:\\Program Files\\nodejs.",
                    "RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            try
            {
                HealthInfo health = ProbeHealth();
                // Replace running RigPulse server if it is non-admin OR older than server/index.mjs (after an update)
                if (health != null && health.IsRigPulse && health.Pid > 0)
                {
                    bool staleServer = IsProcessOlderThanFile(health.Pid, serverScript);
                    if (!health.IsAdmin || staleServer)
                    {
                        TryStopProcess(health.Pid);
                        Thread.Sleep(400);
                        health = ProbeHealth();
                    }
                }

                if (health == null || !health.IsRigPulse)
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = "\"" + serverScript + "\"",
                        WorkingDirectory = rootDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    };
                    // Server auto-exits 6s after the last RigPulse window closes (handles Edge stub handoff cleanly)
                    psi.EnvironmentVariables["RIGPULSE_AUTO_EXIT"] = "1";
                    Process.Start(psi);

                    if (!WaitForServerReady(8000))
                    {
                        MessageBox.Show(
                            "RigPulse backend did not respond on " + BaseUrl + " within 8 seconds.",
                            "RigPulse",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }
                }

                LaunchAppWindow(rootDir);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Failed to launch RigPulse:\n" + ex.Message,
                    "RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private static string FindProjectRoot(string startDir)
        {
            string dir = startDir;
            for (int i = 0; i < 4 && !string.IsNullOrEmpty(dir); i++)
            {
                if (File.Exists(Path.Combine(dir, "server", "index.mjs")))
                {
                    return dir;
                }
                DirectoryInfo parent = Directory.GetParent(dir.TrimEnd('\\', '/'));
                dir = parent != null ? parent.FullName : null;
            }
            return null;
        }

        private static string FindNodeExe()
        {
            string[] candidates =
            {
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\nodejs\node.exe")
            };

            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string segment in pathEnv.Split(';'))
            {
                string trimmed = segment.Trim().Trim('"');
                if (string.IsNullOrEmpty(trimmed)) continue;
                string full = Path.Combine(trimmed, "node.exe");
                if (File.Exists(full)) return full;
            }

            return null;
        }

        private static string FindChromiumAppBrowser()
        {
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates =
            {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                Path.Combine(localApp, @"Google\Chrome\Application\chrome.exe"),
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe"
            };

            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static void LaunchAppWindow(string rootDir)
        {
            string browserExe = FindChromiumAppBrowser();
            if (browserExe != null)
            {
                string profileDir = Path.Combine(rootDir, "data", "app-profile");
                Directory.CreateDirectory(profileDir);

                var psi = new ProcessStartInfo
                {
                    FileName = browserExe,
                    Arguments =
                        "--app=\"" + BaseUrl + "\" " +
                        "--user-data-dir=\"" + profileDir + "\" " +
                        "--start-maximized " +
                        "--no-first-run " +
                        "--no-default-browser-check",
                    UseShellExecute = false
                };

                Process.Start(psi);
                return;
            }

            // Fallback: default system browser
            Process.Start(new ProcessStartInfo { FileName = BaseUrl, UseShellExecute = true });
        }

        private sealed class HealthInfo
        {
            public bool IsRigPulse;
            public bool IsAdmin;
            public int Pid;
        }

        private static HealthInfo ProbeHealth()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(BaseUrl + "/api/health");
                req.Method = "GET";
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream()))
                {
                    string body = reader.ReadToEnd();
                    if (!body.Contains("\"service\":\"rigpulse\"")) return null;
                    int pid = 0;
                    Match m = Regex.Match(body, "\"pid\":(\\d+)");
                    if (m.Success) int.TryParse(m.Groups[1].Value, out pid);
                    bool isAdmin = body.Contains("\"isAdmin\":true");
                    return new HealthInfo { IsRigPulse = true, IsAdmin = isAdmin, Pid = pid };
                }
            }
            catch
            {
                return null;
            }
        }

        private static bool WaitForServerReady(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                HealthInfo h = ProbeHealth();
                if (h != null && h.IsRigPulse) return true;
                Thread.Sleep(150);
            }
            return false;
        }

        private static bool IsProcessOlderThanFile(int pid, string filePath)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    return p.StartTime.ToUniversalTime() < File.GetLastWriteTimeUtc(filePath);
                }
            }
            catch
            {
                return false;
            }
        }

        private static void TryStopProcess(int pid)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    if (!p.HasExited && string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(2000);
                    }
                }
            }
            catch
            {
                // ignore
            }
        }
    }
}
