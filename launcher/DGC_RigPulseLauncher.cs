using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("DGC_RigPulse")]
[assembly: AssemblyDescription("DGC_RigPulse - Windows Performance & Driver Health Studio Launcher")]
[assembly: AssemblyProduct("DGC_RigPulse")]
[assembly: AssemblyCompany("DGC_RigPulse Contributors")]
[assembly: AssemblyCopyright("Copyright (c) 2026 DGC_RigPulse Contributors (MIT License)")]

namespace DGC_RigPulseLauncher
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
                    "Could not find DGC_RigPulse server files (server\\index.mjs).\nKeep DGC_RigPulse.exe inside the DGC_RigPulse folder (or launch it via a shortcut).",
                    "DGC_RigPulse",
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
                    "Frontend build (dist\\index.html) is missing.\nRun 'npm.cmd run build' inside the DGC_RigPulse folder first.",
                    "DGC_RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            string nodeExe = FindNodeExe(rootDir);
            if (nodeExe == null)
            {
                MessageBox.Show(
                    "Node.js runtime (runtime\\node.exe or system node.exe) was not found.\nDownload the self-contained DGC_RigPulse release or install Node.js 22+ from https://nodejs.org.",
                    "DGC_RigPulse",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            try
            {
                int selectedPort = -1;
                string sessionToken = null;
                string bootstrapNonce = null;
                string expectedVersion = ReadPackageVersion(rootDir);
                bool launcherElevated = IsCurrentProcessElevated();
                string runtimeStatePath = GetProtectedRuntimeFilePath(rootDir, launcherElevated);

                using (Mutex initMutex = new Mutex(false, @"Local\DGC_RigPulse_Launcher_Init"))
                {
                    bool lockAcquired = false;
                    try
                    {
                        try
                        {
                            lockAcquired = initMutex.WaitOne(10000);
                        }
                        catch (AbandonedMutexException)
                        {
                            lockAcquired = true;
                        }

                        if (!lockAcquired)
                        {
                            MessageBox.Show(
                                "Another DGC_RigPulse instance is currently starting up. Please try again in a moment.",
                                "DGC_RigPulse",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Warning
                            );
                            return;
                        }

                        HealthInfo health = null;
                        RuntimeState savedState = TryLoadRuntimeState(runtimeStatePath);

                        // 1. Check if this install's verified DGC_RigPulse server is already running
                        for (int p = BasePort; p <= MaxPort; p++)
                        {
                            HealthInfo probe = ProbeHealth(p);
                            if (probe != null && probe.IsRigPulse)
                            {
                                // Require non-empty exact-match rootDir and a valid PID (blocks port-squatting spoofing)
                                if (string.IsNullOrEmpty(probe.RootDir) || !PathsEqual(probe.RootDir, rootDir) || probe.Pid <= 0)
                                {
                                    continue;
                                }
                                if (!IsVerifiedNodeProcess(probe.Pid, nodeExe))
                                {
                                    continue;
                                }
                                // When running elevated, only trust an existing server recorded in our Admin-only runtime state
                                bool matchesSaved =
                                    savedState != null &&
                                    savedState.Port == p &&
                                    savedState.Pid == probe.Pid &&
                                    PathsEqual(savedState.RootDir, rootDir) &&
                                    IsValidHexToken(savedState.Token);
                                if (launcherElevated && !matchesSaved)
                                {
                                    continue;
                                }
                                selectedPort = p;
                                health = probe;
                                if (matchesSaved)
                                {
                                    sessionToken = savedState.Token;
                                }
                                break;
                            }
                        }

                        // 2. Replace running DGC_RigPulse server if non-admin, version-mismatched, missing token, or older than server/dist assets
                        if (health != null && health.IsRigPulse && health.Pid > 0)
                        {
                            DateTime newestAssetUtc = GetNewestAssetWriteTimeUtc(rootDir);
                            bool versionMismatch =
                                !string.IsNullOrEmpty(expectedVersion) &&
                                !string.IsNullOrEmpty(health.Version) &&
                                !string.Equals(health.Version, expectedVersion, StringComparison.OrdinalIgnoreCase);
                            bool staleServer = versionMismatch || IsProcessOlderThanUtc(health.Pid, newestAssetUtc);
                            bool missingToken = string.IsNullOrEmpty(sessionToken);

                            if (!health.IsAdmin || staleServer || missingToken)
                            {
                                TryStopVerifiedNodeProcess(health.Pid, nodeExe);
                                Thread.Sleep(400);
                                health = null;
                                sessionToken = null;
                                if (!IsPortAvailable(selectedPort))
                                {
                                    selectedPort = -1;
                                }
                            }
                            else
                            {
                                // Mint a fresh single-use bootstrap nonce from the running server so the live bearer token never appears on browser CommandLine
                                bootstrapNonce = RequestBootstrapNonce(selectedPort, sessionToken);
                                if (string.IsNullOrEmpty(bootstrapNonce))
                                {
                                    TryStopVerifiedNodeProcess(health.Pid, nodeExe);
                                    Thread.Sleep(400);
                                    health = null;
                                    sessionToken = null;
                                    if (!IsPortAvailable(selectedPort))
                                    {
                                        selectedPort = -1;
                                    }
                                }
                            }
                        }

                        // 3. Pick a free local port if no verified healthy DGC_RigPulse server is active
                        if (health == null || !health.IsRigPulse)
                        {
                            if (selectedPort < 0 || !IsPortAvailable(selectedPort))
                            {
                                selectedPort = FindAvailablePort(BasePort, MaxPort);
                            }

                            if (selectedPort < 0)
                            {
                                MessageBox.Show(
                                    "All local DGC_RigPulse ports (" + BasePort + "-" + MaxPort + ") are currently in use.",
                                    "DGC_RigPulse",
                                    MessageBoxButtons.OK,
                                    MessageBoxIcon.Error
                                );
                                return;
                            }

                            sessionToken = GenerateSessionToken();
                            bootstrapNonce = GenerateSessionToken();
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
                            // Server auto-exits 6s after the last DGC_RigPulse window closes
                            psi.EnvironmentVariables["RIGPULSE_AUTO_EXIT"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_PRODUCTION"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_STRICT_AUTH"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_SESSION_TOKEN"] = sessionToken;
                            psi.EnvironmentVariables["RIGPULSE_BOOTSTRAP_NONCE"] = bootstrapNonce;

                            Process serverProc = Process.Start(psi);
                            bool ready = WaitForServerReady(selectedPort, 8000, serverProc, rootDir);
                            if (!ready)
                            {
                                if (serverProc != null)
                                {
                                    try
                                    {
                                        if (!serverProc.HasExited)
                                        {
                                            serverProc.Kill();
                                            serverProc.WaitForExit(2000);
                                        }
                                    }
                                    catch
                                    {
                                        // ignore cleanup errors
                                    }
                                    serverProc.Dispose();
                                }

                                MessageBox.Show(
                                    "DGC_RigPulse backend did not respond on http://127.0.0.1:" + selectedPort + " within 8 seconds.",
                                    "DGC_RigPulse",
                                    MessageBoxButtons.OK,
                                    MessageBoxIcon.Error
                                );
                                return;
                            }

                            if (serverProc != null)
                            {
                                SaveRuntimeState(runtimeStatePath, selectedPort, serverProc.Id, rootDir, sessionToken, launcherElevated);
                                serverProc.Dispose();
                            }
                        }
                    }
                    finally
                    {
                        if (lockAcquired)
                        {
                            try { initMutex.ReleaseMutex(); } catch { }
                        }
                    }
                }

                string launchUrl = "http://127.0.0.1:" + selectedPort;
                if (!string.IsNullOrEmpty(bootstrapNonce))
                {
                    launchUrl += "/#rigpulse_nonce=" + bootstrapNonce;
                }
                LaunchAppWindow(rootDir, launchUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Failed to launch DGC_RigPulse:\n" + ex.Message,
                    "DGC_RigPulse",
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
            // 1. Prefer bundled zero-prerequisite Node.js runtime inside release packages
            string bundled = Path.Combine(rootDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

            // 2. Check PATH before hardcoded install locations
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string segment in pathEnv.Split(';'))
            {
                string trimmed = segment.Trim().Trim('"');
                if (string.IsNullOrEmpty(trimmed)) continue;
                string full = Path.Combine(trimmed, "node.exe");
                if (File.Exists(full)) return full;
            }

            // 3. Hardcoded standard Node.js install paths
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

        private static bool IsDirectoryWritable(string dirPath)
        {
            try
            {
                Directory.CreateDirectory(dirPath);
                string probeFile = Path.Combine(dirPath, ".write-probe-" + Process.GetCurrentProcess().Id + ".tmp");
                File.WriteAllText(probeFile, "");
                File.Delete(probeFile);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static string ResolveAppProfileDir(string rootDir)
        {
            if (File.Exists(Path.Combine(rootDir, "portable.txt")))
            {
                string portableDir = Path.Combine(rootDir, "data", "app-profile");
                if (IsDirectoryWritable(portableDir))
                {
                    return portableDir;
                }
                return Path.Combine(Path.GetTempPath(), "DGC_RigPulse", "app-profile-" + Process.GetCurrentProcess().Id);
            }

            string shellLocalApp = TryGetShellUserLocalAppData();
            if (!string.IsNullOrEmpty(shellLocalApp))
            {
                return Path.Combine(shellLocalApp, "DGC_RigPulse", "app-profile");
            }

            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localApp, "DGC_RigPulse", "app-profile");
        }

        private static bool IsCurrentProcessElevated()
        {
            try
            {
                using (WindowsIdentity id = WindowsIdentity.GetCurrent())
                {
                    WindowsPrincipal principal = new WindowsPrincipal(id);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch
            {
                return true;
            }
        }

        private static void LaunchAppWindow(string rootDir, string baseUrl)
        {
            bool elevated = IsCurrentProcessElevated();
            string browserExe = FindChromiumAppBrowser();
            string explorerExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");

            if (browserExe != null)
            {
                string profileDir = ResolveAppProfileDir(rootDir);
                if (!elevated)
                {
                    try { Directory.CreateDirectory(profileDir); } catch { }
                }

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

                if (!elevated)
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = browserExe,
                        Arguments = args,
                        UseShellExecute = false
                    });
                    return;
                }
            }

            // Fallback: default system browser via de-elevated explorer.exe (never elevated as Administrator)
            if (TryLaunchDeElevated(explorerExe, "\"" + baseUrl + "\"", rootDir))
            {
                return;
            }

            if (!elevated)
            {
                Process.Start(new ProcessStartInfo { FileName = baseUrl, UseShellExecute = true });
                return;
            }

            MessageBox.Show(
                "DGC_RigPulse backend is running, but a non-elevated browser window could not be started automatically.\n\n" +
                "For security, DGC_RigPulse will not run a web browser as Administrator.\n" +
                "Please open this URL manually in your browser:\n" + baseUrl,
                "DGC_RigPulse",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning
            );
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
            public string Version;
            public string RootDir;
        }

        private static string ExtractJsonString(string json, string key)
        {
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"");
            if (!m.Success) return null;
            return UnescapeJsonString(m.Groups[1].Value);
        }

        private static string UnescapeJsonString(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return raw;
            var sb = new StringBuilder(raw.Length);
            for (int i = 0; i < raw.Length; i++)
            {
                char c = raw[i];
                if (c != '\\' || i + 1 >= raw.Length)
                {
                    sb.Append(c);
                    continue;
                }
                char next = raw[++i];
                switch (next)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u':
                        if (i + 4 < raw.Length)
                        {
                            string hex = raw.Substring(i + 1, 4);
                            int code;
                            if (int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out code))
                            {
                                sb.Append((char)code);
                                i += 4;
                                break;
                            }
                        }
                        sb.Append('u');
                        break;
                    default:
                        sb.Append(next);
                        break;
                }
            }
            return sb.ToString();
        }

        private static HealthInfo ProbeHealth(int port)
        {
            try
            {
                using (var tcp = new TcpClient())
                {
                    IAsyncResult ar = tcp.BeginConnect(IPAddress.Loopback, port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(80))
                    {
                        return null;
                    }
                    tcp.EndConnect(ar);
                }

                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                req.Method = "GET";
                req.Timeout = 700;
                req.ReadWriteTimeout = 700;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream()))
                {
                    string body = reader.ReadToEnd();
                    if (!body.Contains("\"service\":\"dgc_rigpulse\"") && !body.Contains("\"service\":\"rigpulse\"")) return null;
                    int pid = 0;
                    Match m = Regex.Match(body, "\"pid\":(\\d+)");
                    if (m.Success) int.TryParse(m.Groups[1].Value, out pid);
                    bool isAdmin = body.Contains("\"isAdmin\":true");
                    string version = ExtractJsonString(body, "version");
                    string rootDir = ExtractJsonString(body, "rootDir");
                    return new HealthInfo
                    {
                        IsRigPulse = true,
                        IsAdmin = isAdmin,
                        Pid = pid,
                        Version = version,
                        RootDir = rootDir
                    };
                }
            }
            catch
            {
                return null;
            }
        }

        private static bool WaitForServerReady(int port, int timeoutMs, Process serverProc, string expectedRootDir)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                HealthInfo h = ProbeHealth(port);
                if (h != null && h.IsRigPulse && !string.IsNullOrEmpty(h.RootDir) && PathsEqual(h.RootDir, expectedRootDir))
                {
                    if (serverProc == null || h.Pid == serverProc.Id) return true;
                }
                if (serverProc != null && serverProc.HasExited) return false;
                Thread.Sleep(150);
            }
            return false;
        }

        private sealed class RuntimeState
        {
            public int Port;
            public int Pid;
            public string RootDir;
            public string Token;
        }

        private static string GenerateSessionToken()
        {
            byte[] bytes = new byte[32];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            var sb = new StringBuilder(bytes.Length * 2);
            for (int i = 0; i < bytes.Length; i++)
            {
                sb.Append(bytes[i].ToString("x2"));
            }
            return sb.ToString();
        }

        private static bool IsValidHexToken(string token)
        {
            return !string.IsNullOrEmpty(token) && Regex.IsMatch(token, "^[a-f0-9]{32,128}$", RegexOptions.IgnoreCase);
        }

        private static string ComputeShortSha256(string text)
        {
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(text ?? ""));
                var sb = new StringBuilder(16);
                for (int i = 0; i < 8 && i < hash.Length; i++)
                {
                    sb.Append(hash[i].ToString("x2"));
                }
                return sb.ToString();
            }
        }

        private static string GetProtectedRuntimeFilePath(string rootDir, bool elevated)
        {
            string hash = ComputeShortSha256(NormalizeDirPath(rootDir).ToLowerInvariant());
            string baseDir = elevated
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "DGC_RigPulse", "secure")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DGC_RigPulse", "runtime");
            return Path.Combine(baseDir, "runtime-" + hash + ".json");
        }

        private static string RequestBootstrapNonce(int port, string sessionToken)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/session/nonce");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Headers["X-RigPulse-Token"] = sessionToken;
                req.Timeout = 1500;
                req.ReadWriteTimeout = 1500;
                byte[] payload = Encoding.UTF8.GetBytes("{}");
                req.ContentLength = payload.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(payload, 0, payload.Length);
                }
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream()))
                {
                    string body = reader.ReadToEnd();
                    string nonce = ExtractJsonString(body, "nonce");
                    return IsValidHexToken(nonce) ? nonce : null;
                }
            }
            catch
            {
                return null;
            }
        }

        private static void ApplyAdminOnlyDirectoryAcl(string dirPath)
        {
            var security = new DirectorySecurity();
            var adminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
            security.SetOwner(adminsSid);
            security.SetAccessRuleProtection(true, false);
            var flags = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            security.AddAccessRule(new FileSystemAccessRule(adminsSid, FileSystemRights.FullControl, flags, PropagationFlags.None, AccessControlType.Allow));
            security.AddAccessRule(new FileSystemAccessRule(systemSid, FileSystemRights.FullControl, flags, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(dirPath, security);
        }

        private static void EnsureProtectedDirectory(string dirPath, bool adminOnly)
        {
            string parentDir = Path.GetDirectoryName(dirPath);
            if (!string.IsNullOrEmpty(parentDir))
            {
                if (Directory.Exists(parentDir))
                {
                    if ((File.GetAttributes(parentDir) & FileAttributes.ReparsePoint) != 0)
                    {
                        throw new IOException("Refusing reparse point parent directory: " + parentDir);
                    }
                }
                else
                {
                    Directory.CreateDirectory(parentDir);
                }
                if (adminOnly)
                {
                    ApplyAdminOnlyDirectoryAcl(parentDir);
                }
            }
            if (Directory.Exists(dirPath))
            {
                FileAttributes attrs = File.GetAttributes(dirPath);
                if ((attrs & FileAttributes.ReparsePoint) != 0)
                {
                    throw new IOException("Refusing reparse point directory: " + dirPath);
                }
            }
            else
            {
                Directory.CreateDirectory(dirPath);
            }

            if (adminOnly)
            {
                ApplyAdminOnlyDirectoryAcl(dirPath);
            }
        }

        private static string EscapeJsonString(string value)
        {
            if (string.IsNullOrEmpty(value)) return "";
            return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }

        private static void SaveRuntimeState(string filePath, int port, int pid, string rootDir, string token, bool adminOnly)
        {
            try
            {
                string dir = Path.GetDirectoryName(filePath);
                EnsureProtectedDirectory(dir, adminOnly);
                if (File.Exists(filePath) && (File.GetAttributes(filePath) & FileAttributes.ReparsePoint) != 0)
                {
                    return;
                }
                string json =
                    "{\"port\":" + port +
                    ",\"pid\":" + pid +
                    ",\"rootDir\":\"" + EscapeJsonString(NormalizeDirPath(rootDir)) + "\"" +
                    ",\"token\":\"" + EscapeJsonString(token) + "\"}";
                File.WriteAllText(filePath, json, Encoding.UTF8);
            }
            catch
            {
                // Non-fatal: current window still receives token directly
            }
        }

        private static RuntimeState TryLoadRuntimeState(string filePath)
        {
            try
            {
                if (!File.Exists(filePath)) return null;
                if ((File.GetAttributes(filePath) & FileAttributes.ReparsePoint) != 0) return null;
                string json = File.ReadAllText(filePath, Encoding.UTF8);
                int port = 0;
                int pid = 0;
                Match pm = Regex.Match(json, "\"port\"\\s*:\\s*(\\d+)");
                Match idm = Regex.Match(json, "\"pid\"\\s*:\\s*(\\d+)");
                if (pm.Success) int.TryParse(pm.Groups[1].Value, out port);
                if (idm.Success) int.TryParse(idm.Groups[1].Value, out pid);
                string savedRoot = ExtractJsonString(json, "rootDir");
                string token = ExtractJsonString(json, "token");
                if (port <= 0 || pid <= 0 || string.IsNullOrEmpty(savedRoot)) return null;
                return new RuntimeState { Port = port, Pid = pid, RootDir = savedRoot, Token = token };
            }
            catch
            {
                return null;
            }
        }

        private static bool IsVerifiedNodeProcess(int pid, string expectedNodeExe)
        {
            if (pid <= 4) return false;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    if (p.HasExited || !string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase))
                    {
                        return false;
                    }
                    try
                    {
                        string actualExe = p.MainModule != null ? p.MainModule.FileName : null;
                        if (string.IsNullOrEmpty(actualExe)) return false;
                        return PathsEqual(actualExe, expectedNodeExe);
                    }
                    catch
                    {
                        return false;
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        private static string NormalizeDirPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            try
            {
                return Path.GetFullPath(path).TrimEnd('\\', '/');
            }
            catch
            {
                return path.TrimEnd('\\', '/');
            }
        }

        private static bool PathsEqual(string a, string b)
        {
            return string.Equals(NormalizeDirPath(a), NormalizeDirPath(b), StringComparison.OrdinalIgnoreCase);
        }

        private static string ReadPackageVersion(string rootDir)
        {
            try
            {
                string pkgPath = Path.Combine(rootDir, "package.json");
                if (!File.Exists(pkgPath)) return null;
                string json = File.ReadAllText(pkgPath, Encoding.UTF8);
                return ExtractJsonString(json, "version");
            }
            catch
            {
                return null;
            }
        }

        private static DateTime GetNewestAssetWriteTimeUtc(string rootDir)
        {
            DateTime newest = DateTime.MinValue;
            string distIndex = Path.Combine(rootDir, "dist", "index.html");
            if (File.Exists(distIndex))
            {
                DateTime t = File.GetLastWriteTimeUtc(distIndex);
                if (t > newest) newest = t;
            }

            string serverDir = Path.Combine(rootDir, "server");
            if (Directory.Exists(serverDir))
            {
                string[] patterns = new string[] { "*.mjs", "*.ps1" };
                for (int i = 0; i < patterns.Length; i++)
                {
                    try
                    {
                        string[] files = Directory.GetFiles(serverDir, patterns[i], SearchOption.AllDirectories);
                        for (int j = 0; j < files.Length; j++)
                        {
                            DateTime t = File.GetLastWriteTimeUtc(files[j]);
                            if (t > newest) newest = t;
                        }
                    }
                    catch
                    {
                        // ignore inaccessible subdirectories
                    }
                }
            }
            return newest;
        }

        private static bool IsProcessOlderThanUtc(int pid, DateTime thresholdUtc)
        {
            if (thresholdUtc == DateTime.MinValue) return false;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    return p.StartTime.ToUniversalTime() < thresholdUtc;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void TryStopVerifiedNodeProcess(int pid, string expectedNodeExe)
        {
            if (!IsVerifiedNodeProcess(pid, expectedNodeExe)) return;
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
        private const uint TOKEN_IMPERSONATE = 0x0004;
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

        [DllImport("userenv.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "ExpandEnvironmentStringsForUserW")]
        private static extern bool ExpandEnvironmentStringsForUser(
            IntPtr hToken,
            string lpSrc,
            StringBuilder lpDest,
            int dwSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private static bool TryOpenShellPrimaryToken(out IntPtr hPrimaryToken)
        {
            hPrimaryToken = IntPtr.Zero;
            IntPtr hShellProc = IntPtr.Zero;
            IntPtr hShellToken = IntPtr.Zero;

            try
            {
                IntPtr shellWnd = GetShellWindow();
                if (shellWnd == IntPtr.Zero) return false;

                uint shellPid;
                GetWindowThreadProcessId(shellWnd, out shellPid);
                if (shellPid == 0) return false;

                hShellProc = OpenProcess(PROCESS_QUERY_INFORMATION, false, shellPid);
                if (hShellProc == IntPtr.Zero) return false;

                if (!OpenProcessToken(hShellProc, TOKEN_DUPLICATE | TOKEN_QUERY, out hShellToken)) return false;

                uint desired = TOKEN_QUERY | TOKEN_IMPERSONATE | TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID;
                return DuplicateTokenEx(hShellToken, desired, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out hPrimaryToken);
            }
            catch
            {
                hPrimaryToken = IntPtr.Zero;
                return false;
            }
            finally
            {
                if (hShellToken != IntPtr.Zero) CloseHandle(hShellToken);
                if (hShellProc != IntPtr.Zero) CloseHandle(hShellProc);
            }
        }

        private static string TryGetShellUserLocalAppData()
        {
            IntPtr hPrimaryToken = IntPtr.Zero;
            try
            {
                if (!TryOpenShellPrimaryToken(out hPrimaryToken)) return null;
                StringBuilder sb = new StringBuilder(512);
                if (!ExpandEnvironmentStringsForUser(hPrimaryToken, "%LOCALAPPDATA%", sb, sb.Capacity))
                {
                    return null;
                }
                string expanded = sb.ToString();
                if (string.IsNullOrEmpty(expanded) || expanded.IndexOf("%LOCALAPPDATA%", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return null;
                }
                return expanded;
            }
            catch
            {
                return null;
            }
            finally
            {
                if (hPrimaryToken != IntPtr.Zero) CloseHandle(hPrimaryToken);
            }
        }

        private static bool TryLaunchDeElevated(string exePath, string arguments, string workingDir)
        {
            IntPtr hPrimaryToken = IntPtr.Zero;
            PROCESS_INFORMATION procInfo = new PROCESS_INFORMATION();

            try
            {
                if (!TryOpenShellPrimaryToken(out hPrimaryToken))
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
            }
        }

        #endregion
    }
}
