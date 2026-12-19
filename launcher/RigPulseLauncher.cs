using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("RigPulse")]
[assembly: AssemblyDescription("RigPulse - Windows Performance & Driver Health Studio Launcher")]
[assembly: AssemblyProduct("RigPulse")]
[assembly: AssemblyCompany("RigPulse Contributors")]
[assembly: AssemblyCopyright("Copyright (c) 2026 RigPulse Contributors (MIT License)")]

namespace RigPulseLauncher
{
    internal static class Program
    {
        private const int BasePort = 4780;
        private const int MaxPort = 4799;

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

            string nodeExe = FindNodeExe(rootDir);
            if (nodeExe == null)
            {
                MessageBox.Show(
                    "Node.js runtime (runtime\\node.exe or system node.exe) was not found.\nDownload the self-contained RigPulse release or install Node.js 20+ from https://nodejs.org.",
                    "RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            try
            {
                int selectedPort = -1;
                HealthInfo health = null;

                // 1. Check if RigPulse is already running on any port in the range
                for (int p = BasePort; p <= MaxPort; p++)
                {
                    HealthInfo probe = ProbeHealth(p);
                    if (probe != null && probe.IsRigPulse)
                    {
                        selectedPort = p;
                        health = probe;
                        break;
                    }
                }

                // 2. Replace running RigPulse server if non-admin or older than server/index.mjs
                if (health != null && health.IsRigPulse && health.Pid > 0)
                {
                    bool staleServer = IsProcessOlderThanFile(health.Pid, serverScript);
                    if (!health.IsAdmin || staleServer)
                    {
                        TryStopProcess(health.Pid);
                        Thread.Sleep(400);
                        health = ProbeHealth(selectedPort);
                    }
                }

                // 3. Pick a free local port if no healthy RigPulse server is active
                if (health == null || !health.IsRigPulse)
                {
                    if (selectedPort < 0 || !IsPortAvailable(selectedPort))
                    {
                        selectedPort = FindAvailablePort(BasePort, MaxPort);
                    }

                    if (selectedPort < 0)
                    {
                        MessageBox.Show(
                            "All local RigPulse ports (" + BasePort + "-" + MaxPort + ") are currently in use.",
                            "RigPulse",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }

                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = "\"" + serverScript + "\"",
                        WorkingDirectory = rootDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    };
                    psi.EnvironmentVariables["RIGPULSE_PORT"] = selectedPort.ToString();
                    // Server auto-exits 6s after the last RigPulse window closes
                    psi.EnvironmentVariables["RIGPULSE_AUTO_EXIT"] = "1";
                    Process.Start(psi);

                    if (!WaitForServerReady(selectedPort, 8000))
                    {
                        MessageBox.Show(
                            "RigPulse backend did not respond on http://127.0.0.1:" + selectedPort + " within 8 seconds.",
                            "RigPulse",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }
                }

                LaunchAppWindow(rootDir, "http://127.0.0.1:" + selectedPort);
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

        private static string FindNodeExe(string rootDir)
        {
            // Prefer bundled zero-prerequisite Node.js runtime inside release packages
            string bundled = Path.Combine(rootDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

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
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
                Path.Combine(localApp, @"BraveSoftware\Brave-Browser\Application\brave.exe")
            };

            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static string ResolveAppProfileDir(string rootDir)
        {
            if (File.Exists(Path.Combine(rootDir, "portable.txt")))
            {
                return Path.Combine(rootDir, "data", "app-profile");
            }
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localApp, "RigPulse", "app-profile");
        }

        private static void LaunchAppWindow(string rootDir, string baseUrl)
        {
            string browserExe = FindChromiumAppBrowser();
            if (browserExe != null)
            {
                string profileDir = ResolveAppProfileDir(rootDir);
                Directory.CreateDirectory(profileDir);

                string args =
                    "--app=\"" + baseUrl + "\" " +
                    "--user-data-dir=\"" + profileDir + "\" " +
                    "--start-maximized " +
                    "--no-first-run " +
                    "--no-default-browser-check " +
                    "--disable-background-networking " +
                    "--disable-component-update " +
                    "--disable-sync " +
                    "--disable-features=msEdgeSidebarV2,msHubApps,msUndersideButton";

                // Launch the browser at standard (non-elevated) user integrity so external links never run as Administrator
                if (TryLaunchDeElevated(browserExe, args, rootDir))
                {
                    return;
                }

                var psi = new ProcessStartInfo
                {
                    FileName = browserExe,
                    Arguments = args,
                    UseShellExecute = false
                };
                Process.Start(psi);
                return;
            }

            // Fallback: default system browser
            if (!TryLaunchDeElevated(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "\"" + baseUrl + "\"", rootDir))
            {
                Process.Start(new ProcessStartInfo { FileName = baseUrl, UseShellExecute = true });
            }
        }

        private static bool IsPortAvailable(int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(IPAddress.Loopback, port);
                listener.Start();
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (listener != null)
                {
                    try { listener.Stop(); } catch { }
                }
            }
        }

        private static int FindAvailablePort(int startPort, int endPort)
        {
            for (int p = startPort; p <= endPort; p++)
            {
                if (IsPortAvailable(p)) return p;
            }
            return -1;
        }

        private sealed class HealthInfo
        {
            public bool IsRigPulse;
            public bool IsAdmin;
            public int Pid;
        }

        private static HealthInfo ProbeHealth(int port)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                req.Method = "GET";
                req.Timeout = 700;
                req.ReadWriteTimeout = 700;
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

        private static bool WaitForServerReady(int port, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                HealthInfo h = ProbeHealth(port);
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

        #region Win32 De-Elevated Launch (Medium Integrity via Explorer Shell Token)

        private const uint PROCESS_QUERY_INFORMATION = 0x0400;
        private const uint TOKEN_DUPLICATE = 0x0002;
        private const uint TOKEN_QUERY = 0x0008;
        private const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
        private const uint TOKEN_ADJUST_DEFAULT = 0x0080;
        private const uint TOKEN_ADJUST_SESSIONID = 0x0100;
        private const int SecurityImpersonation = 2;
        private const int TokenPrimary = 1;
        private const uint LOGON_WITH_PROFILE = 0x00000001;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr GetShellWindow();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool DuplicateTokenEx(
            IntPtr hExistingToken,
            uint dwDesiredAccess,
            IntPtr lpTokenAttributes,
            int ImpersonationLevel,
            int TokenType,
            out IntPtr phNewToken);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessWithTokenW(
            IntPtr hToken,
            uint dwLogonFlags,
            string lpApplicationName,
            string lpCommandLine,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private static bool TryLaunchDeElevated(string exePath, string arguments, string workingDir)
        {
            IntPtr hShellProc = IntPtr.Zero;
            IntPtr hShellToken = IntPtr.Zero;
            IntPtr hPrimaryToken = IntPtr.Zero;
            PROCESS_INFORMATION procInfo = new PROCESS_INFORMATION();

            try
            {
                IntPtr shellWnd = GetShellWindow();
                if (shellWnd == IntPtr.Zero) return false;

                uint shellPid;
                GetWindowThreadProcessId(shellWnd, out shellPid);
                if (shellPid == 0) return false;

                hShellProc = OpenProcess(PROCESS_QUERY_INFORMATION, false, shellPid);
                if (hShellProc == IntPtr.Zero) return false;

                if (!OpenProcessToken(hShellProc, TOKEN_DUPLICATE, out hShellToken)) return false;

                uint desired = TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID;
                if (!DuplicateTokenEx(hShellToken, desired, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out hPrimaryToken))
                {
                    return false;
                }

                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
                string cmdLine = "\"" + exePath + "\" " + arguments;

                bool ok = CreateProcessWithTokenW(
                    hPrimaryToken,
                    LOGON_WITH_PROFILE,
                    null,
                    cmdLine,
                    0,
                    IntPtr.Zero,
                    workingDir,
                    ref si,
                    out procInfo
                );

                if (ok)
                {
                    if (procInfo.hProcess != IntPtr.Zero) CloseHandle(procInfo.hProcess);
                    if (procInfo.hThread != IntPtr.Zero) CloseHandle(procInfo.hThread);
                    return true;
                }
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (hPrimaryToken != IntPtr.Zero) CloseHandle(hPrimaryToken);
                if (hShellToken != IntPtr.Zero) CloseHandle(hShellToken);
                if (hShellProc != IntPtr.Zero) CloseHandle(hShellProc);
            }
        }

        #endregion
    }
}
