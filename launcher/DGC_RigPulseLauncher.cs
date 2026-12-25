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
            // Harden DLL search order before any non-KnownDLL P/Invoke (e.g., userenv.dll) loads
            try { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32); } catch { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            // Scoop's shortcut leads through a link to the newest version, but Node.js runs the server from the
            // real folder. So find that one first, and use only that one.
            string rootDir = FindProjectRoot(ResolveLinks(AppDomain.CurrentDomain.BaseDirectory));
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

            bool launcherElevated = IsCurrentProcessElevated();
            string nodeExe = FindNodeExe(rootDir, launcherElevated);
            if (nodeExe == null)
            {
                MessageBox.Show(
                    "Node.js runtime (runtime\\node.exe or system node.exe) was not found.\nDownload the self-contained DGC_RigPulse release or install Node.js 22.15+ from https://nodejs.org.",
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
                string runtimeStatePath = GetProtectedRuntimeFilePath(rootDir, launcherElevated);
                string shellLocalApp = TryGetShellUserLocalAppData();
                string appProfileDir = ResolveAppProfileDirCore(rootDir, launcherElevated, shellLocalApp);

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
                        RuntimeState savedState = TryLoadRuntimeState(runtimeStatePath, launcherElevated);

                        // 1. Probe only the saved runtime port for this install's verified DGC_RigPulse server
                        if (savedState != null &&
                            savedState.Port >= BasePort &&
                            savedState.Port <= MaxPort &&
                            savedState.Pid > 0 &&
                            PathsEqual(savedState.RootDir, rootDir) &&
                            IsValidHexToken(savedState.Token) &&
                            IsVerifiedNodeProcess(savedState.Pid, nodeExe, savedState.Port, false))
                        {
                            HealthInfo probe = ProbeHealth(savedState.Port, savedState.Token);
                            // A PC that is hard at work can be slow to answer. Don't start a second server because of that.
                            for (int i = 0; i < 5 && probe == null && IsVerifiedNodeProcess(savedState.Pid, nodeExe, savedState.Port, false); i++)
                            {
                                Thread.Sleep(200);
                                probe = ProbeHealth(savedState.Port, savedState.Token);
                            }
                            if (probe != null &&
                                probe.IsRigPulse &&
                                probe.Pid == savedState.Pid &&
                                !string.IsNullOrEmpty(probe.RootDir) &&
                                PathsEqual(probe.RootDir, rootDir) &&
                                IsVerifiedNodeProcess(probe.Pid, nodeExe, savedState.Port, launcherElevated && probe.IsAdmin))
                            {
                                selectedPort = savedState.Port;
                                health = probe;
                                sessionToken = savedState.Token;
                            }
                        }

                        // 2. Replace running DGC_RigPulse server if non-admin, version-mismatched, missing token, or older than server/dist assets,
                        //    unless it is busy: stopping it would cut off a repair or an install
                        if (health != null && health.IsRigPulse && health.Pid > 0)
                        {
                            bool isPackagedBuild =
                                File.Exists(Path.Combine(rootDir, "portable.txt")) ||
                                File.Exists(Path.Combine(rootDir, "runtime", "node.exe"));
                            DateTime newestAssetUtc = isPackagedBuild ? DateTime.MinValue : GetNewestAssetWriteTimeUtc(rootDir);
                            if (newestAssetUtc > DateTime.UtcNow.AddMinutes(2))
                            {
                                // Timezone-naive ZIP timestamps can appear hours ahead of UTC on UTC- PCs; never kill a healthy server on future mtimes
                                newestAssetUtc = DateTime.MinValue;
                            }
                            bool versionMismatch =
                                !string.IsNullOrEmpty(expectedVersion) &&
                                !string.IsNullOrEmpty(health.Version) &&
                                !string.Equals(health.Version, expectedVersion, StringComparison.OrdinalIgnoreCase);
                            bool staleServer = versionMismatch || IsProcessOlderThanUtc(health.Pid, newestAssetUtc);
                            bool missingToken = string.IsNullOrEmpty(sessionToken);

                            if (health.IsBusy && versionMismatch)
                            {
                                MessageBox.Show(
                                    "DGC_RigPulse is still finishing a job in an older version (" + health.Version + ").\nPlease wait for it to finish, then open DGC_RigPulse again.",
                                    "DGC_RigPulse",
                                    MessageBoxButtons.OK,
                                    MessageBoxIcon.Information
                                );
                                return;
                            }

                            if (!health.IsBusy && (!health.IsAdmin || staleServer || missingToken))
                            {
                                TryStopVerifiedNodeProcess(health.Pid, nodeExe, selectedPort, false);
                                CloseRigPulseAppWindows(appProfileDir);
                                health = null;
                                sessionToken = null;
                                if (!WaitForPortAvailable(selectedPort, 2000))
                                {
                                    selectedPort = -1;
                                }
                            }
                            else
                            {
                                // Mint a fresh single-use bootstrap nonce from the running server so the live bearer token never appears on browser CommandLine
                                bootstrapNonce = RequestBootstrapNonce(selectedPort, sessionToken);
                                if (string.IsNullOrEmpty(bootstrapNonce) && health.IsBusy)
                                {
                                    MessageBox.Show(
                                        "DGC_RigPulse is still finishing a job in the background. Please try again in a moment.",
                                        "DGC_RigPulse",
                                        MessageBoxButtons.OK,
                                        MessageBoxIcon.Information
                                    );
                                    return;
                                }
                                if (string.IsNullOrEmpty(bootstrapNonce))
                                {
                                    TryStopVerifiedNodeProcess(health.Pid, nodeExe, selectedPort, launcherElevated);
                                    CloseRigPulseAppWindows(appProfileDir);
                                    health = null;
                                    sessionToken = null;
                                    if (!WaitForPortAvailable(selectedPort, 2000))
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
                            // Scrub dangerous inherited Node/OpenSSL/proxy/PowerShell/RigPulse override env vars before launching node.exe
                            string[] scrubVars =
                            {
                                "NODE_OPTIONS",
                                "NODE_PATH",
                                "NODE_EXTRA_CA_CERTS",
                                "NODE_ICU_DATA",
                                "NODE_TLS_REJECT_UNAUTHORIZED",
                                "NODE_USE_ENV_PROXY",
                                "NODE_REPL_EXTERNAL_MODULE",
                                "NODE_V8_COVERAGE",
                                "NODE_REDIRECT_WARNINGS",
                                "NODE_COMPILE_CACHE",
                                "NODE_COMPILE_CACHE_PORTABLE",
                                "NODE_PRESERVE_SYMLINKS",
                                "NODE_PRESERVE_SYMLINKS_MAIN",
                                "NODE_DISABLE_COLORS",
                                "COR_ENABLE_PROFILING",
                                "COR_PROFILER",
                                "COR_PROFILER_PATH",
                                "COR_PROFILER_PATH_32",
                                "COR_PROFILER_PATH_64",
                                "CORECLR_ENABLE_PROFILING",
                                "CORECLR_PROFILER",
                                "CORECLR_PROFILER_PATH",
                                "HTTP_PROXY",
                                "HTTPS_PROXY",
                                "ALL_PROXY",
                                "NO_PROXY",
                                "SSL_CERT_FILE",
                                "SSL_CERT_DIR",
                                "OPENSSL_CONF",
                                "OPENSSL_MODULES",
                                "OPENSSL_ENGINES",
                                "PSModulePath",
                                "DGC_RIGPULSE_ADMIN_DIR",
                                "DGC_RIGPULSE_DATA_DIR",
                                "RIGPULSE_DATA_DIR",
                                "RIGPULSE_APP_PROFILE_DIR",
                                "RIGPULSE_UPDATE_REPO",
                                "RIGPULSE_DEV"
                            };
                            for (int i = 0; i < scrubVars.Length; i++)
                            {
                                if (psi.EnvironmentVariables.ContainsKey(scrubVars[i]))
                                {
                                    psi.EnvironmentVariables.Remove(scrubVars[i]);
                                }
                            }
                            string commonAppData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
                            if (!string.IsNullOrEmpty(commonAppData))
                            {
                                psi.EnvironmentVariables["ProgramData"] = commonAppData;
                            }
                            string windowsDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
                            if (!string.IsNullOrEmpty(windowsDir))
                            {
                                psi.EnvironmentVariables["SystemRoot"] = windowsDir;
                                psi.EnvironmentVariables["WINDIR"] = windowsDir;
                            }
                            psi.EnvironmentVariables["RIGPULSE_PORT"] = selectedPort.ToString();
                            // Server auto-exits 6s after the last DGC_RigPulse window closes, or once its last job is done
                            psi.EnvironmentVariables["RIGPULSE_AUTO_EXIT"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_PRODUCTION"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_STRICT_AUTH"] = "1";
                            psi.EnvironmentVariables["RIGPULSE_SESSION_TOKEN"] = sessionToken;
                            psi.EnvironmentVariables["RIGPULSE_BOOTSTRAP_NONCE"] = bootstrapNonce;
                            if (!string.IsNullOrEmpty(appProfileDir))
                            {
                                psi.EnvironmentVariables["RIGPULSE_APP_PROFILE_DIR"] = appProfileDir;
                            }

                            Process serverProc = Process.Start(psi);
                            bool ready = WaitForServerReady(selectedPort, 30000, serverProc, rootDir, sessionToken);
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
                                    "DGC_RigPulse could not start. Your PC may be busy, so wait a minute and try again.\nIf it keeps happening, restart your PC.",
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
                LaunchAppWindowCore(rootDir, launchUrl, launcherElevated, shellLocalApp, appProfileDir);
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
            string dir = NormalizeDirPath(startDir);
            for (int i = 0; i < 4 && !string.IsNullOrEmpty(dir); i++)
            {
                if (File.Exists(Path.Combine(dir, "server", "index.mjs")))
                {
                    return dir;
                }
                string root = NormalizeDirPath(Path.GetPathRoot(dir));
                if (string.Equals(dir, root, StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }
                DirectoryInfo parent = Directory.GetParent(dir);
                if (parent == null)
                {
                    break;
                }
                dir = NormalizeDirPath(parent.FullName);
            }
            return null;
        }

        private static bool IsStrictDriveAbsolutePath(string p)
        {
            return !string.IsNullOrEmpty(p) && Regex.IsMatch(p, @"^[A-Za-z]:\\");
        }

        private static bool IsPathUnderDirectory(string candidatePath, string trustedDir)
        {
            if (string.IsNullOrEmpty(candidatePath) || string.IsNullOrEmpty(trustedDir)) return false;
            string normCandidate = NormalizeDirPath(candidatePath);
            string normTrusted = NormalizeDirPath(trustedDir);
            if (!IsStrictDriveAbsolutePath(normCandidate) || !IsStrictDriveAbsolutePath(normTrusted)) return false;
            return string.Equals(normCandidate, normTrusted, StringComparison.OrdinalIgnoreCase) ||
                   normCandidate.StartsWith(normTrusted + "\\", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsTrustedElevatedNodePath(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath)) return false;
            string[] trustedRoots =
            {
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)
            };
            for (int i = 0; i < trustedRoots.Length; i++)
            {
                if (IsPathUnderDirectory(fullPath, trustedRoots[i]))
                {
                    return true;
                }
            }
            // Only allow a direct child of System32 (never subdirectories such as System32\Tasks or System32\spool\drivers\color)
            string sys32 = Environment.GetFolderPath(Environment.SpecialFolder.System);
            if (!string.IsNullOrEmpty(sys32))
            {
                string parentDir = Path.GetDirectoryName(fullPath);
                if (!string.IsNullOrEmpty(parentDir) &&
                    IsStrictDriveAbsolutePath(parentDir) &&
                    IsStrictDriveAbsolutePath(sys32) &&
                    string.Equals(NormalizeDirPath(parentDir), NormalizeDirPath(sys32), StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        private static string FindNodeExe(string rootDir, bool elevated)
        {
            // 1. Prefer bundled zero-prerequisite Node.js runtime inside release packages
            string bundled = Path.Combine(rootDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string[] systemCandidates =
            {
                !string.IsNullOrEmpty(programFiles) ? Path.Combine(programFiles, @"nodejs\node.exe") : @"C:\Program Files\nodejs\node.exe",
                !string.IsNullOrEmpty(programFilesX86) ? Path.Combine(programFilesX86, @"nodejs\node.exe") : @"C:\Program Files (x86)\nodejs\node.exe"
            };

            // 2. When elevated, prefer trusted Program Files installs before scanning PATH
            if (elevated)
            {
                foreach (string sysPath in systemCandidates)
                {
                    if (File.Exists(sysPath)) return sysPath;
                }
            }

            // 3. Check strict drive-absolute PATH entries (when elevated, restrict to ProgramFiles/ProgramFiles(x86)/System32)
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string segment in pathEnv.Split(';'))
            {
                string trimmed = segment.Trim().Trim('"');
                if (!IsStrictDriveAbsolutePath(trimmed)) continue;
                try
                {
                    string full = Path.GetFullPath(Path.Combine(trimmed, "node.exe"));
                    if (!IsStrictDriveAbsolutePath(full)) continue;
                    if (elevated && !IsTrustedElevatedNodePath(full)) continue;
                    if (File.Exists(full)) return full;
                }
                catch
                {
                    // ignore malformed PATH entries
                }
            }

            if (elevated)
            {
                return null;
            }

            // 4. Hardcoded standard Node.js install paths (non-elevated only includes LocalAppData)
            string[] candidates =
            {
                systemCandidates[0],
                systemCandidates[1],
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
            return FindChromiumAppBrowserCore(null);
        }

        private static string FindChromiumAppBrowserCore(string cachedShellLocalApp)
        {
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string shellLocalApp = !string.IsNullOrEmpty(cachedShellLocalApp)
                ? cachedShellLocalApp
                : TryGetShellUserLocalAppData();
            string localApp = !string.IsNullOrEmpty(shellLocalApp)
                ? shellLocalApp
                : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string pf = !string.IsNullOrEmpty(programFiles) ? programFiles : @"C:\Program Files";
            string pf86 = !string.IsNullOrEmpty(programFilesX86) ? programFilesX86 : @"C:\Program Files (x86)";

            string[] candidates =
            {
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                !string.IsNullOrEmpty(localApp) ? Path.Combine(localApp, @"Google\Chrome\Application\chrome.exe") : null,
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                !string.IsNullOrEmpty(localApp) ? Path.Combine(localApp, @"BraveSoftware\Brave-Browser\Application\brave.exe") : null
            };

            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path)) return path;
            }
            return null;
        }

        private static bool IsDirectoryWritable(string dirPath, bool createIfMissing)
        {
            string probeFile = null;
            try
            {
                if (!Directory.Exists(dirPath))
                {
                    if (!createIfMissing) return false;
                    Directory.CreateDirectory(dirPath);
                }
                probeFile = Path.Combine(dirPath, ".write-probe-" + GenerateSessionToken().Substring(0, 16) + ".tmp");
                using (var fs = new FileStream(probeFile, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose))
                {
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsProtectedInstallDir(string rootDir)
        {
            if (string.IsNullOrEmpty(rootDir)) return true;
            if (File.Exists(Path.Combine(rootDir, "unins000.exe")) ||
                File.Exists(Path.Combine(rootDir, "unins000.dat")))
            {
                return true;
            }
            string[] protectedRoots =
            {
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFilesX86),
                Environment.GetFolderPath(Environment.SpecialFolder.Windows)
            };
            for (int i = 0; i < protectedRoots.Length; i++)
            {
                if (IsPathUnderDirectory(rootDir, protectedRoots[i]))
                {
                    return true;
                }
            }
            return false;
        }

        // Scoop keeps the data of <scoop>\apps\<app>\<version> in <scoop>\persist\<app>\data, and puts a link to it
        // in place of the data folder. If the link leads exactly there, use the folder behind it. Any other link is
        // refused later on. The server has the same rule (findScoopDataDir in audit-store.mjs).
        private static string FindPortableDataDir(string rootDir)
        {
            string dataDir = Path.Combine(rootDir, "data");
            Match scoop = Regex.Match(rootDir, @"^(.+)\\apps\\([^\\]+)\\[^\\]+$", RegexOptions.IgnoreCase);
            if (!scoop.Success) return dataDir;
            string scoopDataDir = scoop.Groups[1].Value + @"\persist\" + scoop.Groups[2].Value + @"\data";
            return PathsEqual(ResolveLinks(dataDir), scoopDataDir) ? scoopDataDir : dataDir;
        }

        private static string ResolveAppProfileDir(string rootDir, bool elevated)
        {
            return ResolveAppProfileDirCore(rootDir, elevated, null);
        }

        private static string ResolveAppProfileDirCore(string rootDir, bool elevated, string cachedShellLocalApp)
        {
            string portableMarker = Path.Combine(rootDir, "portable.txt");
            if (File.Exists(portableMarker) &&
                !IsReparsePoint(portableMarker) &&
                !(elevated && IsProtectedInstallDir(rootDir)))
            {
                string dataDir = FindPortableDataDir(rootDir);
                string portableDir = Path.Combine(dataDir, "app-profile");
                // While elevated, avoid creating app-profile as Admin; probe existing data dir or rootDir instead
                string probeDir = elevated
                    ? (Directory.Exists(dataDir) ? dataDir : rootDir)
                    : portableDir;
                if (!((Directory.Exists(portableDir) || File.Exists(portableDir)) && IsReparsePoint(portableDir)) &&
                    !HasReparsePointInExistingChain(probeDir) &&
                    IsDirectoryWritable(probeDir, !elevated))
                {
                    return portableDir;
                }
            }

            string shellLocalApp = !string.IsNullOrEmpty(cachedShellLocalApp)
                ? cachedShellLocalApp
                : TryGetShellUserLocalAppData();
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
            string shellLocalApp = TryGetShellUserLocalAppData();
            string profileDir = ResolveAppProfileDirCore(rootDir, elevated, shellLocalApp);
            LaunchAppWindowCore(rootDir, baseUrl, elevated, shellLocalApp, profileDir);
        }

        private static void LaunchAppWindowCore(string rootDir, string baseUrl, bool elevated, string shellLocalApp, string profileDir)
        {
            string browserExe = FindChromiumAppBrowserCore(shellLocalApp);
            string explorerExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");

            if (browserExe != null)
            {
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
                listener.ExclusiveAddressUse = true;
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
            public bool IsBusy;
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

        private static string ReadBoundedString(Stream stream, int maxBytes, int totalTimeoutMs)
        {
            if (stream == null || maxBytes <= 0 || totalTimeoutMs <= 0) return "";
            var sw = Stopwatch.StartNew();
            using (var ms = new MemoryStream())
            {
                byte[] buf = new byte[2048];
                int total = 0;
                while (total < maxBytes)
                {
                    long elapsed = sw.ElapsedMilliseconds;
                    if (elapsed >= totalTimeoutMs) break;
                    int remaining = (int)Math.Min(int.MaxValue, totalTimeoutMs - elapsed);
                    if (remaining <= 0) break;
                    if (stream.CanTimeout)
                    {
                        try { stream.ReadTimeout = remaining; } catch { }
                    }
                    int toRead = Math.Min(buf.Length, maxBytes - total);
                    int n = stream.Read(buf, 0, toRead);
                    if (n <= 0) break;
                    ms.Write(buf, 0, n);
                    total += n;
                }
                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        private static bool WaitForPortAvailable(int port, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (true)
            {
                if (IsPortAvailable(port)) return true;
                if (sw.ElapsedMilliseconds >= timeoutMs) return false;
                Thread.Sleep(20);
            }
        }

        // The server only says where it runs, and as what, to someone who has its session token
        private static HealthInfo ProbeHealth(int port, string sessionToken)
        {
            return ProbeHealthCore(port, sessionToken, true, 80);
        }

        private static HealthInfo ProbeHealthCore(int port, string sessionToken, bool checkElevation, int connectTimeoutMs)
        {
            try
            {
                using (var tcp = new TcpClient())
                {
                    IAsyncResult ar = tcp.BeginConnect(IPAddress.Loopback, port, null, null);
                    using (WaitHandle wh = ar.AsyncWaitHandle)
                    {
                        if (!wh.WaitOne(connectTimeoutMs))
                        {
                            return null;
                        }
                    }
                    tcp.EndConnect(ar);
                }

                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                req.Method = "GET";
                req.AllowAutoRedirect = false;
                req.KeepAlive = false;
                req.Proxy = null;
                req.Headers["X-RigPulse-Token"] = sessionToken;
                req.Timeout = 400;
                req.ReadWriteTimeout = 400;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var stream = resp.GetResponseStream())
                {
                    if ((int)resp.StatusCode != 200) return null;
                    string body = ReadBoundedString(stream, 16384, 500);
                    if (!Regex.IsMatch(body, "\"service\"\\s*:\\s*\"(?:dgc_)?rigpulse\"")) return null;
                    int pid = 0;
                    Match m = Regex.Match(body, "\"pid\"\\s*:\\s*(\\d+)");
                    if (m.Success) int.TryParse(m.Groups[1].Value, out pid);
                    // The server answers before it knows whether it is elevated, so ask Windows when needed
                    bool isAdmin = checkElevation ? IsProcessElevated(pid) : false;
                    bool isBusy = Regex.IsMatch(body, "\"busy\"\\s*:\\s*true");
                    string version = ExtractJsonString(body, "version");
                    string rootDir = ExtractJsonString(body, "rootDir");
                    return new HealthInfo
                    {
                        IsRigPulse = true,
                        IsAdmin = isAdmin,
                        IsBusy = isBusy,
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

        private static bool WaitForServerReady(int port, int timeoutMs, Process serverProc, string expectedRootDir, string sessionToken)
        {
            int[] backoffMs = new int[] { 20, 35, 60, 100, 150 };
            int attempt = 0;
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (serverProc != null && serverProc.HasExited) return false;
                HealthInfo h = ProbeHealthCore(port, sessionToken, false, 20);
                if (h != null && h.IsRigPulse && !string.IsNullOrEmpty(h.RootDir) && PathsEqual(h.RootDir, expectedRootDir))
                {
                    if (serverProc == null || h.Pid == serverProc.Id) return true;
                }
                if (serverProc != null && serverProc.HasExited) return false;
                int sleepMs = backoffMs[Math.Min(attempt, backoffMs.Length - 1)];
                attempt++;
                Thread.Sleep(sleepMs);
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

        // One record per Windows account and sign-in session. The server changes the settings of the account it
        // runs as, so someone else who opens DGC_RigPulse gets their own server instead of joining this one.
        private static string GetProtectedRuntimeFilePath(string rootDir, bool elevated)
        {
            string owner;
            using (WindowsIdentity id = WindowsIdentity.GetCurrent())
            using (Process self = Process.GetCurrentProcess())
            {
                owner = id.User.Value + "|" + self.SessionId;
            }
            string hash = ComputeShortSha256(NormalizeDirPath(rootDir).ToLowerInvariant() + "|" + owner);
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
                req.AllowAutoRedirect = false;
                req.KeepAlive = false;
                req.Proxy = null;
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
                using (var stream = resp.GetResponseStream())
                {
                    if ((int)resp.StatusCode != 200) return null;
                    string body = ReadBoundedString(stream, 16384, 1500);
                    string nonce = ExtractJsonString(body, "nonce");
                    return IsValidHexToken(nonce) ? nonce : null;
                }
            }
            catch
            {
                return null;
            }
        }

        private static bool IsTrustedAdminSid(SecurityIdentifier sid)
        {
            if (sid == null) return false;
            return sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid) ||
                   sid.IsWellKnown(WellKnownSidType.LocalSystemSid);
        }

        private static bool HasOnlyTrustedAdminWriteAccess(RawSecurityDescriptor sd)
        {
            if (sd == null || sd.DiscretionaryAcl == null) return false;
            const int WRITE_RIGHTS_MASK =
                (int)(FileSystemRights.WriteData |
                      FileSystemRights.AppendData |
                      FileSystemRights.WriteExtendedAttributes |
                      FileSystemRights.WriteAttributes |
                      FileSystemRights.Delete |
                      FileSystemRights.DeleteSubdirectoriesAndFiles |
                      FileSystemRights.ChangePermissions |
                      FileSystemRights.TakeOwnership |
                      FileSystemRights.FullControl);

            foreach (GenericAce ace in sd.DiscretionaryAcl)
            {
                CommonAce commonAce = ace as CommonAce;
                if (commonAce == null) return false;
                if (commonAce.AceType == AceType.AccessAllowed &&
                    (commonAce.AccessMask & WRITE_RIGHTS_MASK) != 0 &&
                    !IsTrustedAdminSid(commonAce.SecurityIdentifier))
                {
                    return false;
                }
            }
            return true;
        }

        private static void VerifyHandleSecurity(string path, bool isDirectory, bool requireAdminOwner, bool requireStrictDacl, bool applyAdminAcl, bool requireSingleLink)
        {
            uint access = READ_CONTROL;
            if (applyAdminAcl)
            {
                access |= WRITE_DAC | WRITE_OWNER;
            }
            uint flags = FILE_FLAG_OPEN_REPARSE_POINT;
            if (isDirectory)
            {
                flags |= FILE_FLAG_BACKUP_SEMANTICS;
            }

            IntPtr handle = CreateFileW(
                path,
                access,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                IntPtr.Zero,
                OPEN_EXISTING,
                flags,
                IntPtr.Zero);

            if (handle == IntPtr.Zero || handle == INVALID_HANDLE_VALUE)
            {
                throw new IOException("Unable to open path safely: " + path);
            }

            IntPtr pSd = IntPtr.Zero;
            try
            {
                BY_HANDLE_FILE_INFORMATION info;
                if (!GetFileInformationByHandle(handle, out info))
                {
                    throw new IOException("Unable to inspect handle attributes: " + path);
                }
                if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
                {
                    throw new IOException("Refusing reparse point: " + path);
                }
                bool handleIsDir = (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
                if (handleIsDir != isDirectory)
                {
                    throw new IOException("Unexpected filesystem object type: " + path);
                }
                if (requireSingleLink && !isDirectory && info.nNumberOfLinks != 1)
                {
                    throw new IOException("Refusing hardlinked file (nlink=" + info.nNumberOfLinks + "): " + path);
                }

                if (requireAdminOwner || requireStrictDacl)
                {
                    IntPtr pOwner;
                    IntPtr pGroup;
                    IntPtr pDacl;
                    IntPtr pSacl;
                    uint secErr = GetSecurityInfo(
                        handle,
                        SE_FILE_OBJECT,
                        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                        out pOwner,
                        out pGroup,
                        out pDacl,
                        out pSacl,
                        out pSd);
                    if (secErr != 0 || pSd == IntPtr.Zero || pOwner == IntPtr.Zero)
                    {
                        throw new IOException("Unable to read security descriptor: " + path);
                    }

                    uint sdLen = GetSecurityDescriptorLength(pSd);
                    if (sdLen == 0)
                    {
                        throw new IOException("Empty security descriptor: " + path);
                    }
                    byte[] sdBytes = new byte[sdLen];
                    Marshal.Copy(pSd, sdBytes, 0, (int)sdLen);
                    RawSecurityDescriptor rsd = new RawSecurityDescriptor(sdBytes, 0);

                    if (requireAdminOwner && !IsTrustedAdminSid(rsd.Owner))
                    {
                        throw new IOException("Refusing untrusted owner on protected path: " + path);
                    }
                    if (requireStrictDacl && !HasOnlyTrustedAdminWriteAccess(rsd))
                    {
                        throw new IOException("Refusing permissive write ACE on protected path: " + path);
                    }
                }

                if (applyAdminAcl)
                {
                    var adminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
                    var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
                    byte[] ownerBytes = new byte[adminsSid.BinaryLength];
                    adminsSid.GetBinaryForm(ownerBytes, 0);

                    AceFlags aceFlags = isDirectory
                        ? (AceFlags.ContainerInherit | AceFlags.ObjectInherit)
                        : AceFlags.None;
                    var dacl = new RawAcl(2, 2);
                    dacl.InsertAce(0, new CommonAce(aceFlags, AceQualifier.AccessAllowed, (int)FileSystemRights.FullControl, adminsSid, false, null));
                    dacl.InsertAce(1, new CommonAce(aceFlags, AceQualifier.AccessAllowed, (int)FileSystemRights.FullControl, systemSid, false, null));
                    byte[] daclBytes = new byte[dacl.BinaryLength];
                    dacl.GetBinaryForm(daclBytes, 0);

                    uint setErr = SetSecurityInfo(
                        handle,
                        SE_FILE_OBJECT,
                        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                        ownerBytes,
                        IntPtr.Zero,
                        daclBytes,
                        IntPtr.Zero);
                    if (setErr != 0)
                    {
                        throw new IOException("Failed to apply admin-only ACL by handle (" + setErr + "): " + path);
                    }
                }
            }
            finally
            {
                if (pSd != IntPtr.Zero) LocalFree(pSd);
                CloseHandle(handle);
            }
        }

        private static void ApplyAdminOnlyDirectoryAcl(string dirPath, bool requireAdminOwner = true)
        {
            VerifyHandleSecurity(dirPath, true, requireAdminOwner, false, true, false);
        }

        private static bool IsReparsePoint(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        }

        private static bool HasReparsePointInExistingChain(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            string full;
            try
            {
                full = Path.GetFullPath(path);
            }
            catch
            {
                return true;
            }
            string root = NormalizeDirPath(Path.GetPathRoot(full));
            string current = NormalizeDirPath(full);
            while (!string.IsNullOrEmpty(current) && !string.Equals(current, root, StringComparison.OrdinalIgnoreCase))
            {
                if (Directory.Exists(current) || File.Exists(current))
                {
                    if (IsReparsePoint(current))
                    {
                        return true;
                    }
                }
                DirectoryInfo parent = Directory.GetParent(current);
                string next = parent != null ? NormalizeDirPath(parent.FullName) : null;
                if (string.IsNullOrEmpty(next) || string.Equals(next, current, StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }
                current = next;
            }
            return false;
        }

        // Where a folder really is, if there is a link on the way to it
        private static string ResolveLinks(string dirPath)
        {
            if (!HasReparsePointInExistingChain(dirPath)) return dirPath;
            IntPtr handle = CreateFileW(
                dirPath,
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                IntPtr.Zero,
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                IntPtr.Zero);
            if (handle == INVALID_HANDLE_VALUE) return dirPath;
            try
            {
                var sb = new StringBuilder(1024);
                uint length = GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
                if (length == 0 || length >= sb.Capacity) return dirPath;
                string realPath = sb.ToString();
                if (realPath.StartsWith(@"\\?\UNC\", StringComparison.Ordinal)) return @"\\" + realPath.Substring(8);
                return realPath.StartsWith(@"\\?\", StringComparison.Ordinal) ? realPath.Substring(4) : realPath;
            }
            finally
            {
                CloseHandle(handle);
            }
        }

        private static void AssertNoReparsePointInChain(string path)
        {
            if (HasReparsePointInExistingChain(path))
            {
                throw new IOException("Refusing reparse point in directory chain: " + path);
            }
        }

        private static void EnsureProtectedDirectory(string dirPath, bool adminOnly)
        {
            AssertNoReparsePointInChain(dirPath);

            string parentDir = Path.GetDirectoryName(dirPath);
            if (!string.IsNullOrEmpty(parentDir))
            {
                bool parentExisted = Directory.Exists(parentDir);
                if (parentExisted)
                {
                    if (IsReparsePoint(parentDir))
                    {
                        throw new IOException("Refusing reparse point parent directory: " + parentDir);
                    }
                }
                else
                {
                    Directory.CreateDirectory(parentDir);
                }
                AssertNoReparsePointInChain(parentDir);
                if (adminOnly)
                {
                    ApplyAdminOnlyDirectoryAcl(parentDir, parentExisted);
                    AssertNoReparsePointInChain(parentDir);
                }
            }
            bool dirExisted = Directory.Exists(dirPath);
            if (dirExisted)
            {
                if (IsReparsePoint(dirPath))
                {
                    throw new IOException("Refusing reparse point directory: " + dirPath);
                }
            }
            else
            {
                Directory.CreateDirectory(dirPath);
            }
            AssertNoReparsePointInChain(dirPath);

            if (adminOnly)
            {
                ApplyAdminOnlyDirectoryAcl(dirPath, dirExisted);
                AssertNoReparsePointInChain(dirPath);
            }
        }

        private static void ApplyAdminOnlyFileAcl(string filePath, bool requireAdminOwner = true)
        {
            VerifyHandleSecurity(filePath, false, requireAdminOwner, false, true, true);
        }

        private static string EscapeJsonString(string value)
        {
            if (string.IsNullOrEmpty(value)) return "";
            var sb = new StringBuilder(value.Length + 8);
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u").Append(((int)c).ToString("x4"));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            return sb.ToString();
        }

        private static void SaveRuntimeState(string filePath, int port, int pid, string rootDir, string token, bool adminOnly)
        {
            string tmpPath = null;
            try
            {
                string dir = Path.GetDirectoryName(filePath);
                EnsureProtectedDirectory(dir, adminOnly);
                if (File.Exists(filePath) && IsReparsePoint(filePath))
                {
                    return;
                }
                string json =
                    "{\"port\":" + port +
                    ",\"pid\":" + pid +
                    ",\"rootDir\":\"" + EscapeJsonString(NormalizeDirPath(rootDir)) + "\"" +
                    ",\"token\":\"" + EscapeJsonString(token) + "\"}";

                tmpPath = filePath + "." + GenerateSessionToken().Substring(0, 8) + ".tmp";
                byte[] utf8NoBom = new UTF8Encoding(false).GetBytes(json);
                using (var fs = new FileStream(tmpPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.Write(utf8NoBom, 0, utf8NoBom.Length);
                    fs.Flush(true);
                }
                AssertNoReparsePointInChain(dir);
                if (IsReparsePoint(tmpPath))
                {
                    return;
                }
                if (adminOnly)
                {
                    ApplyAdminOnlyFileAcl(tmpPath, false);
                }
                if (File.Exists(filePath))
                {
                    VerifyHandleSecurity(filePath, false, adminOnly, false, false, true);
                    File.Replace(tmpPath, filePath, null, true);
                }
                else
                {
                    File.Move(tmpPath, filePath);
                }
                tmpPath = null;
                if (adminOnly)
                {
                    ApplyAdminOnlyFileAcl(filePath);
                }
            }
            catch
            {
                // Non-fatal: current window still receives bootstrap nonce directly
            }
            finally
            {
                if (tmpPath != null)
                {
                    try { File.Delete(tmpPath); } catch { }
                }
            }
        }

        private static RuntimeState TryLoadRuntimeState(string filePath)
        {
            return TryLoadRuntimeState(filePath, IsCurrentProcessElevated());
        }

        private static RuntimeState TryLoadRuntimeState(string filePath, bool requireAdminProtected)
        {
            try
            {
                if (!File.Exists(filePath)) return null;
                if (HasReparsePointInExistingChain(filePath)) return null;
                if (requireAdminProtected)
                {
                    string dirPath = Path.GetDirectoryName(filePath);
                    string parentDir = !string.IsNullOrEmpty(dirPath) ? Path.GetDirectoryName(dirPath) : null;
                    if (string.IsNullOrEmpty(dirPath) || string.IsNullOrEmpty(parentDir)) return null;
                    VerifyHandleSecurity(parentDir, true, true, true, false, false);
                    VerifyHandleSecurity(dirPath, true, true, true, false, false);
                    VerifyHandleSecurity(filePath, false, true, true, false, true);
                }
                else
                {
                    VerifyHandleSecurity(filePath, false, false, false, false, true);
                }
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

        private static bool IsProcessListeningOnLoopbackPort(int pid, int port)
        {
            if (pid <= 4 || port <= 0 || port > 65535) return false;
            int bufferSize = 0;
            uint res = GetExtendedTcpTable(IntPtr.Zero, ref bufferSize, false, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
            if (bufferSize <= 0) return false;
            IntPtr tcpTablePtr = Marshal.AllocHGlobal(bufferSize);
            try
            {
                res = GetExtendedTcpTable(tcpTablePtr, ref bufferSize, false, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
                if (res != 0) return false;
                int rowCount = Marshal.ReadInt32(tcpTablePtr);
                IntPtr rowPtr = new IntPtr(tcpTablePtr.ToInt64() + 4);
                int rowSize = Marshal.SizeOf(typeof(MIB_TCPROW_OWNER_PID));
                for (int i = 0; i < rowCount; i++)
                {
                    MIB_TCPROW_OWNER_PID row = (MIB_TCPROW_OWNER_PID)Marshal.PtrToStructure(rowPtr, typeof(MIB_TCPROW_OWNER_PID));
                    rowPtr = new IntPtr(rowPtr.ToInt64() + rowSize);
                    if ((int)row.dwOwningPid != pid) continue;
                    int localPort = (int)(((row.dwLocalPort & 0xFF) << 8) | ((row.dwLocalPort >> 8) & 0xFF));
                    if (localPort == port && (row.dwLocalAddr == 0x0100007Fu || row.dwLocalAddr == 0u))
                    {
                        return true;
                    }
                }
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                Marshal.FreeHGlobal(tcpTablePtr);
            }
        }

        private static bool IsProcessElevated(int pid)
        {
            if (pid <= 4) return false;
            IntPtr hProc = IntPtr.Zero;
            IntPtr hToken = IntPtr.Zero;
            try
            {
                hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
                if (hProc == IntPtr.Zero) return false;
                if (!OpenProcessToken(hProc, TOKEN_QUERY, out hToken)) return false;
                uint elevated = 0;
                uint returnLen = 0;
                if (!GetTokenInformation(hToken, TokenElevation, out elevated, sizeof(uint), out returnLen))
                {
                    return false;
                }
                return elevated != 0;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (hToken != IntPtr.Zero) CloseHandle(hToken);
                if (hProc != IntPtr.Zero) CloseHandle(hProc);
            }
        }

        private static bool IsVerifiedNodeProcess(int pid, string expectedNodeExe)
        {
            return IsVerifiedNodeProcess(pid, expectedNodeExe, 0, false);
        }

        private static bool IsVerifiedNodeProcess(int pid, string expectedNodeExe, int expectedPort, bool requireElevated)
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
                        if (string.IsNullOrEmpty(actualExe) || !PathsEqual(actualExe, expectedNodeExe))
                        {
                            return false;
                        }
                    }
                    catch
                    {
                        return false;
                    }
                }
                if (expectedPort > 0 && !IsProcessListeningOnLoopbackPort(pid, expectedPort))
                {
                    return false;
                }
                if (requireElevated && !IsProcessElevated(pid))
                {
                    return false;
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static string NormalizeDirPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            string full;
            try
            {
                full = Path.GetFullPath(path);
            }
            catch
            {
                full = path;
            }
            string root = Path.GetPathRoot(full);
            if (!string.IsNullOrEmpty(root) && string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
            {
                return full;
            }
            return full.TrimEnd('\\', '/');
        }

        private static bool PathsEqual(string a, string b)
        {
            return string.Equals(NormalizeDirPath(a), NormalizeDirPath(b), StringComparison.OrdinalIgnoreCase);
        }

        private static string ExtractTopLevelJsonString(string json, string targetKey)
        {
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(targetKey)) return null;
            int i = 0;
            int len = json.Length;
            int depth = 0;
            while (i < len)
            {
                char c = json[i];
                if (c == '{')
                {
                    depth++;
                    i++;
                }
                else if (c == '}')
                {
                    depth--;
                    i++;
                }
                else if (c == '"')
                {
                    int start = i + 1;
                    i++;
                    while (i < len)
                    {
                        if (json[i] == '\\' && i + 1 < len)
                        {
                            i += 2;
                            continue;
                        }
                        if (json[i] == '"') break;
                        i++;
                    }
                    if (i >= len) break;
                    string strVal = json.Substring(start, i - start);
                    i++;
                    if (depth == 1 && string.Equals(strVal, targetKey, StringComparison.Ordinal))
                    {
                        int j = i;
                        while (j < len && char.IsWhiteSpace(json[j])) j++;
                        if (j < len && json[j] == ':')
                        {
                            j++;
                            while (j < len && char.IsWhiteSpace(json[j])) j++;
                            if (j < len && json[j] == '"')
                            {
                                int vStart = j + 1;
                                j++;
                                while (j < len)
                                {
                                    if (json[j] == '\\' && j + 1 < len)
                                    {
                                        j += 2;
                                        continue;
                                    }
                                    if (json[j] == '"')
                                    {
                                        return UnescapeJsonString(json.Substring(vStart, j - vStart));
                                    }
                                    j++;
                                }
                            }
                        }
                    }
                }
                else
                {
                    i++;
                }
            }
            return null;
        }

        private static string ReadPackageVersion(string rootDir)
        {
            try
            {
                string pkgPath = Path.Combine(rootDir, "package.json");
                if (!File.Exists(pkgPath)) return null;
                string json = File.ReadAllText(pkgPath, Encoding.UTF8);
                return ExtractTopLevelJsonString(json, "version");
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

        private static System.Collections.Generic.List<int> GetDescendantProcessIds(int rootPid, DateTime rootStartUtc)
        {
            var result = new System.Collections.Generic.List<int>();
            IntPtr snap = INVALID_HANDLE_VALUE;
            try
            {
                snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
                if (snap == INVALID_HANDLE_VALUE) return result;

                var childrenByParent = new System.Collections.Generic.Dictionary<int, System.Collections.Generic.List<int>>();
                PROCESSENTRY32W entry = new PROCESSENTRY32W();
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
                if (Process32FirstW(snap, ref entry))
                {
                    do
                    {
                        int procId = unchecked((int)entry.th32ProcessID);
                        int parentId = unchecked((int)entry.th32ParentProcessID);
                        if (procId <= 4 || procId == parentId) continue;
                        System.Collections.Generic.List<int> list;
                        if (!childrenByParent.TryGetValue(parentId, out list))
                        {
                            list = new System.Collections.Generic.List<int>();
                            childrenByParent[parentId] = list;
                        }
                        list.Add(procId);
                    } while (Process32NextW(snap, ref entry));
                }

                var visited = new System.Collections.Generic.HashSet<int>();
                visited.Add(rootPid);
                var queue = new System.Collections.Generic.Queue<int>();
                queue.Enqueue(rootPid);
                while (queue.Count > 0)
                {
                    int cur = queue.Dequeue();
                    System.Collections.Generic.List<int> kids;
                    if (!childrenByParent.TryGetValue(cur, out kids)) continue;
                    for (int i = 0; i < kids.Count; i++)
                    {
                        int kid = kids[i];
                        if (!visited.Add(kid)) continue;
                        if (rootStartUtc != DateTime.MinValue)
                        {
                            try
                            {
                                using (Process kp = Process.GetProcessById(kid))
                                {
                                    if (kp.StartTime.ToUniversalTime() < rootStartUtc) continue;
                                }
                            }
                            catch
                            {
                                continue;
                            }
                        }
                        result.Add(kid);
                        queue.Enqueue(kid);
                    }
                }
            }
            catch
            {
                // ignore snapshot enumeration errors
            }
            finally
            {
                if (snap != INVALID_HANDLE_VALUE && snap != IntPtr.Zero) CloseHandle(snap);
            }
            return result;
        }

        private static void TryStopVerifiedNodeProcess(int pid, string expectedNodeExe, int expectedPort, bool requireElevated)
        {
            if (!IsVerifiedNodeProcess(pid, expectedNodeExe, expectedPort, requireElevated)) return;

            DateTime rootStartUtc = DateTime.MinValue;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    if (p.HasExited || !string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase)) return;
                    try { rootStartUtc = p.StartTime.ToUniversalTime(); } catch { }
                }
            }
            catch
            {
                return;
            }

            // Terminate descendants + target directly via Win32 snapshot + Process.Kill() (avoids ~1s taskkill.exe spawn)
            var descendants = GetDescendantProcessIds(pid, rootStartUtc);
            for (int i = descendants.Count - 1; i >= 0; i--)
            {
                try
                {
                    using (Process cp = Process.GetProcessById(descendants[i]))
                    {
                        if (!cp.HasExited)
                        {
                            cp.Kill();
                            cp.WaitForExit(2000);
                        }
                    }
                }
                catch
                {
                    // already exited or inaccessible
                }
            }

            bool targetStillAlive = false;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    if (!p.HasExited && string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        targetStillAlive = !p.WaitForExit(2000) && !p.HasExited;
                    }
                }
            }
            catch (ArgumentException)
            {
                targetStillAlive = false;
            }
            catch
            {
                try
                {
                    using (Process p = Process.GetProcessById(pid))
                    {
                        targetStillAlive = !p.HasExited && string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase);
                    }
                }
                catch
                {
                    targetStillAlive = false;
                }
            }

            if (!targetStillAlive) return;

            // Fallback to taskkill.exe only if the target process is still alive after direct kill
            try
            {
                string taskkill = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe");
                if (File.Exists(taskkill))
                {
                    using (Process tk = Process.Start(new ProcessStartInfo
                    {
                        FileName = taskkill,
                        Arguments = "/T /F /PID " + pid,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    }))
                    {
                        if (tk != null) tk.WaitForExit(3000);
                    }
                }
            }
            catch
            {
                // ignore
            }
        }

        private static bool CommandLineMatchesUserDataDir(string cmdLine, string expectedProfileDir)
        {
            if (string.IsNullOrEmpty(cmdLine) || string.IsNullOrEmpty(expectedProfileDir)) return false;
            string expectedNorm = NormalizeDirPath(expectedProfileDir);
            if (string.IsNullOrEmpty(expectedNorm)) return false;

            MatchCollection matches = Regex.Matches(
                cmdLine,
                "(?:^|\\s)--user-data-dir=(?:\"([^\"]+)\"|([^\\s\"]+))",
                RegexOptions.IgnoreCase
            );
            foreach (Match m in matches)
            {
                string val = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
                if (!string.IsNullOrEmpty(val) && PathsEqual(val, expectedNorm))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool IsRigPulseWindowTitle(string title)
        {
            if (string.IsNullOrEmpty(title)) return false;
            return title.IndexOf("RigPulse", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   title.IndexOf("127.0.0.1", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   title.IndexOf("localhost", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static string TryGetProcessCommandLine(int pid)
        {
            if (pid <= 4) return null;
            IntPtr hProc = IntPtr.Zero;
            IntPtr buf = IntPtr.Zero;
            try
            {
                hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
                if (hProc == IntPtr.Zero) return null;
                uint needed = 0;
                NtQueryInformationProcess(hProc, ProcessCommandLineInformation, IntPtr.Zero, 0, out needed);
                if (needed == 0 || needed > 65536) return null;
                buf = Marshal.AllocHGlobal((int)needed);
                int status = NtQueryInformationProcess(hProc, ProcessCommandLineInformation, buf, needed, out needed);
                if (status != 0) return null;
                UNICODE_STRING us = (UNICODE_STRING)Marshal.PtrToStructure(buf, typeof(UNICODE_STRING));
                if (us.Buffer == IntPtr.Zero || us.Length == 0) return "";
                return Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
            }
            catch
            {
                return null;
            }
            finally
            {
                if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf);
                if (hProc != IntPtr.Zero) CloseHandle(hProc);
            }
        }

        private static void CloseRigPulseAppWindows(string profileDir)
        {
            if (string.IsNullOrEmpty(profileDir)) return;
            string normProfile = NormalizeDirPath(profileDir);
            if (!normProfile.EndsWith(@"\app-profile", StringComparison.OrdinalIgnoreCase)) return;

            var matchedPids = new System.Collections.Generic.HashSet<int>();
            string[] browserNames = { "chrome", "msedge", "brave" };
            for (int b = 0; b < browserNames.Length; b++)
            {
                Process[] procs = null;
                try { procs = Process.GetProcessesByName(browserNames[b]); } catch { continue; }
                if (procs == null) continue;
                for (int i = 0; i < procs.Length; i++)
                {
                    try
                    {
                        int pid = procs[i].Id;
                        string cmd = TryGetProcessCommandLine(pid);
                        if (string.IsNullOrEmpty(cmd)) continue;
                        if (Regex.IsMatch(cmd, "(?:^|\\s)--type=", RegexOptions.IgnoreCase)) continue;
                        if (CommandLineMatchesUserDataDir(cmd, normProfile))
                        {
                            matchedPids.Add(pid);
                        }
                    }
                    catch
                    {
                        // ignore inaccessible process
                    }
                    finally
                    {
                        procs[i].Dispose();
                    }
                }
            }
            if (matchedPids.Count == 0) return;

            var closedPids = new System.Collections.Generic.HashSet<int>();
            try
            {
                EnumWindows((hWnd, lParam) =>
                {
                    if (!IsWindowVisible(hWnd)) return true;
                    uint winPid;
                    GetWindowThreadProcessId(hWnd, out winPid);
                    if (!matchedPids.Contains((int)winPid)) return true;
                    var sb = new StringBuilder(512);
                    int len = GetWindowTextW(hWnd, sb, sb.Capacity);
                    string title = len > 0 ? sb.ToString() : "";
                    if (IsRigPulseWindowTitle(title))
                    {
                        PostMessageW(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                        closedPids.Add((int)winPid);
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
                // ignore enumeration error
            }

            if (closedPids.Count == 0) return;
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 3500)
            {
                bool anyRunning = false;
                foreach (int pid in closedPids)
                {
                    try
                    {
                        using (Process p = Process.GetProcessById(pid))
                        {
                            if (!p.HasExited)
                            {
                                anyRunning = true;
                                break;
                            }
                        }
                    }
                    catch
                    {
                        // exited
                    }
                }
                if (!anyRunning) break;
                Thread.Sleep(100);
            }
        }

        #region Win32 De-Elevated Launch (Medium Integrity via Explorer Shell Token)

        private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);
        private const uint LOAD_LIBRARY_SEARCH_SYSTEM32 = 0x00000800;
        private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        private const uint PROCESS_QUERY_INFORMATION = 0x0400;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const uint TOKEN_DUPLICATE = 0x0002;
        private const uint TOKEN_IMPERSONATE = 0x0004;
        private const uint TOKEN_QUERY = 0x0008;
        private const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
        private const uint TOKEN_ADJUST_DEFAULT = 0x0080;
        private const uint TOKEN_ADJUST_SESSIONID = 0x0100;
        private const int SecurityImpersonation = 2;
        private const int TokenPrimary = 1;
        private const int TokenElevation = 20;
        private const uint LOGON_WITH_PROFILE = 0x00000001;
        private const uint READ_CONTROL = 0x00020000;
        private const uint WRITE_DAC = 0x00040000;
        private const uint WRITE_OWNER = 0x00080000;
        private const uint FILE_SHARE_READ = 0x00000001;
        private const uint FILE_SHARE_WRITE = 0x00000002;
        private const uint FILE_SHARE_DELETE = 0x00000004;
        private const uint OPEN_EXISTING = 3;
        private const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
        private const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
        private const uint FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
        private const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
        private const int SE_FILE_OBJECT = 1;
        private const uint OWNER_SECURITY_INFORMATION = 0x00000001;
        private const uint DACL_SECURITY_INFORMATION = 0x00000004;
        private const uint PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000;
        private const int AF_INET = 2;
        private const int TCP_TABLE_OWNER_PID_LISTENER = 3;
        private const int ProcessCommandLineInformation = 60;
        private const uint WM_CLOSE = 0x0010;
        private const uint TH32CS_SNAPPROCESS = 0x00000002;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32W
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct UNICODE_STRING
        {
            public ushort Length;
            public ushort MaximumLength;
            public IntPtr Buffer;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct BY_HANDLE_FILE_INFORMATION
        {
            public uint dwFileAttributes;
            public uint ftCreationTimeLow;
            public uint ftCreationTimeHigh;
            public uint ftLastAccessTimeLow;
            public uint ftLastAccessTimeHigh;
            public uint ftLastWriteTimeLow;
            public uint ftLastWriteTimeHigh;
            public uint dwVolumeSerialNumber;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint nNumberOfLinks;
            public uint nFileIndexHigh;
            public uint nFileIndexLow;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MIB_TCPROW_OWNER_PID
        {
            public uint dwState;
            public uint dwLocalAddr;
            public uint dwLocalPort;
            public uint dwRemoteAddr;
            public uint dwRemotePort;
            public uint dwOwningPid;
        }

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

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetDefaultDllDirectories(uint DirectoryFlags);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll")]
        private static extern IntPtr GetShellWindow();

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("ntdll.dll")]
        private static extern int NtQueryInformationProcess(
            IntPtr ProcessHandle,
            int ProcessInformationClass,
            IntPtr ProcessInformation,
            uint ProcessInformationLength,
            out uint ReturnLength);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool DuplicateTokenEx(
            IntPtr hExistingToken,
            uint dwDesiredAccess,
            IntPtr lpTokenAttributes,
            int ImpersonationLevel,
            int TokenType,
            out IntPtr phNewToken);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessWithTokenW(
            IntPtr hToken,
            uint dwLogonFlags,
            string lpApplicationName,
            StringBuilder lpCommandLine,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("userenv.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "ExpandEnvironmentStringsForUserW")]
        private static extern bool ExpandEnvironmentStringsForUser(
            IntPtr hToken,
            string lpSrc,
            StringBuilder lpDest,
            int dwSize);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("userenv.dll", SetLastError = true)]
        private static extern bool CreateEnvironmentBlock(out IntPtr lpEnvironment, IntPtr hToken, bool bInherit);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("userenv.dll", SetLastError = true)]
        private static extern bool DestroyEnvironmentBlock(IntPtr lpEnvironment);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateFileW(
            string lpFileName,
            uint dwDesiredAccess,
            uint dwShareMode,
            IntPtr lpSecurityAttributes,
            uint dwCreationDisposition,
            uint dwFlagsAndAttributes,
            IntPtr hTemplateFile);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern uint GetFinalPathNameByHandleW(
            IntPtr hFile,
            StringBuilder lpszFilePath,
            uint cchFilePath,
            uint dwFlags);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(
            IntPtr hFile,
            out BY_HANDLE_FILE_INFORMATION lpFileInformation);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr LocalFree(IntPtr hMem);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern uint GetSecurityInfo(
            IntPtr handle,
            int ObjectType,
            uint SecurityInfo,
            out IntPtr ppsidOwner,
            out IntPtr ppsidGroup,
            out IntPtr ppDacl,
            out IntPtr ppSacl,
            out IntPtr ppSecurityDescriptor);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern uint GetSecurityDescriptorLength(IntPtr pSecurityDescriptor);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern uint SetSecurityInfo(
            IntPtr handle,
            int ObjectType,
            uint SecurityInfo,
            byte[] psidOwner,
            IntPtr psidGroup,
            byte[] pDacl,
            IntPtr pSacl);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(
            IntPtr TokenHandle,
            int TokenInformationClass,
            out uint TokenInformation,
            uint TokenInformationLength,
            out uint ReturnLength);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern uint GetExtendedTcpTable(
            IntPtr pTcpTable,
            ref int pdwSize,
            bool bOrder,
            int ulAf,
            int TableClass,
            uint Reserved);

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
            IntPtr lpEnv = IntPtr.Zero;
            PROCESS_INFORMATION procInfo = new PROCESS_INFORMATION();

            try
            {
                if (!TryOpenShellPrimaryToken(out hPrimaryToken))
                {
                    return false;
                }

                if (!CreateEnvironmentBlock(out lpEnv, hPrimaryToken, false) || lpEnv == IntPtr.Zero)
                {
                    return false;
                }
                uint creationFlags = CREATE_UNICODE_ENVIRONMENT;

                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
                var cmdLine = new StringBuilder("\"" + exePath + "\" " + arguments);

                bool ok = CreateProcessWithTokenW(
                    hPrimaryToken,
                    LOGON_WITH_PROFILE,
                    null,
                    cmdLine,
                    creationFlags,
                    lpEnv,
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
                if (lpEnv != IntPtr.Zero) DestroyEnvironmentBlock(lpEnv);
                if (hPrimaryToken != IntPtr.Zero) CloseHandle(hPrimaryToken);
            }
        }

        #endregion
    }
}
