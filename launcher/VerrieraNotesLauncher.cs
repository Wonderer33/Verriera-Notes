using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Verriera Notes")]
[assembly: AssemblyDescription("Local-first desktop launcher for Verriera Notes")]
[assembly: AssemblyCompany("Verriera Notes contributors")]
[assembly: AssemblyProduct("Verriera Notes")]
[assembly: AssemblyCopyright("MIT License - Verriera Notes contributors")]
[assembly: AssemblyVersion("2.0.3.0")]
[assembly: AssemblyFileVersion("2.0.3.0")]

namespace VerrieraNotesLauncher
{
    internal static class Program
    {
        internal static readonly string AppDir = AppDomain.CurrentDomain.BaseDirectory;
        internal static readonly bool Standalone = Directory.Exists(Path.Combine(AppDir, "Files", "python"));
        // The Microsoft Store package has this file. Its own port lets it run beside the ZIP editions.
        internal static readonly bool Store = Standalone && File.Exists(Path.Combine(AppDir, "Files", "store-edition"));
        private const string ZipPort = "4187";
        internal static readonly string Port = Store ? "4197" : Standalone ? ZipPort : "4177";
        internal static readonly string Url = "http://127.0.0.1:" + Port;
        private static readonly string LocalDataDir =
            Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Verriera Notes");
        // Windows deletes what a Store app keeps in AppData when it is uninstalled, so those notes live in the user's folder.
        internal static readonly string DataDir = Store
            ? Path.Combine(Environment.GetEnvironmentVariable("USERPROFILE") ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Verriera Notes")
            : Standalone ? LocalDataDir : ResolveRoot();
        private const string HealthPath = "/api/whisper/status";
        private const string MutexName = @"Local\VerrieraNotesDesktopLauncher_v1";

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName + Port, out createdNew))
            {
                string root = ResolveRoot();
                if (!createdNew)
                {
                    // Already running in the tray, or still starting after an earlier double-click: show its window.
                    Stopwatch waited = Stopwatch.StartNew();
                    bool up = IsServerUp();
                    while (!up && waited.ElapsedMilliseconds < 30000)
                    {
                        Thread.Sleep(250);
                        up = IsServerUp();
                    }
                    if (up) OpenAppWindow(Url);
                    else OpenDefaultBrowser(Url);
                    return;
                }

                if (Store && !OfferZipNotes()) return;

                bool noWindow = args.Length > 0 && string.Equals(args[0], "--tray", StringComparison.OrdinalIgnoreCase);
                Application.Run(new TrayApp(root, noWindow));
            }
        }

        private static string ResolveRoot()
        {
            if (Standalone) return Path.Combine(AppDir, "Files");
            string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(exeDir, "server.py"))) return exeDir;
            string parent = Directory.GetParent(exeDir) != null ? Directory.GetParent(exeDir).FullName : exeDir;
            if (File.Exists(Path.Combine(parent, "server.py"))) return parent;
            return exeDir;
        }

        // First start of the Store edition: offers to copy the notes of the ZIP edition. False: close without starting.
        private static bool OfferZipNotes()
        {
            string target = Path.Combine(DataDir, "vault");
            string source = Path.Combine(LocalDataDir, "vault");
            if (Directory.Exists(target) || !File.Exists(Path.Combine(source, "channels.json"))) return true;
            if (MessageBox.Show(
                "Notes from the ZIP edition of Verriera Notes are on this PC.\n\nCopy them into this edition? The originals stay where they are, and the two copies are separate from then on.",
                "Verriera Notes", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return true;
            while (IsServerUp(ZipPort))
            {
                if (MessageBox.Show(
                    "The ZIP edition is still running. Right-click its icon near the clock, choose Quit Verriera Notes, then press Retry.",
                    "Verriera Notes", MessageBoxButtons.RetryCancel, MessageBoxIcon.Information) != DialogResult.Retry) return false;
            }
            // Copied under another name first, so an interrupted copy is never taken for the whole vault.
            string partial = Path.Combine(DataDir, "vault-copying");
            try
            {
                if (Directory.Exists(partial)) Directory.Delete(partial, true);
                CopyFolder(source, partial);
                Directory.Move(partial, target);
                return true;
            }
            catch (Exception ex)
            {
                MessageBox.Show("The notes could not be copied. Nothing was changed in the originals.\n\n" + ex.Message,
                    "Verriera Notes", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }

        private static void CopyFolder(string source, string target)
        {
            Directory.CreateDirectory(target);
            foreach (string file in Directory.GetFiles(source))
            {
                // A copy is a new vault: phones pair with it again.
                string name = Path.GetFileName(file);
                if (name == "lan_auth.json" || name == "vault-id.json") continue;
                File.Copy(file, Path.Combine(target, name));
            }
            foreach (string folder in Directory.GetDirectories(source))
            {
                string name = Path.GetFileName(folder);
                if (name != ".verriera-writers") CopyFolder(folder, Path.Combine(target, name));
            }
        }

        public static bool IsServerUp()
        {
            return IsServerUp(Port);
        }

        // The ports of the other editions: setup, standalone ZIP and Store.
        private static readonly string[] OtherPorts = Array.FindAll(new[] { "4177", ZipPort, "4197" }, delegate(string p) { return p != Port; });

        public static bool OtherEditionUp()
        {
            return Array.Exists(OtherPorts, IsServerUp);
        }

        private static bool IsServerUp(string port)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + HealthPath);
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 400;
                }
            }
            catch
            {
                return false;
            }
        }

        public static string FindBrowserExe()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates =
            {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
            };
            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        // Shows the app window that is already open, or opens one.
        public static void OpenAppWindow(string url)
        {
            // One at a time, so a second double-click finds the window that the first one is still opening.
            using (Mutex opening = new Mutex(false, MutexName + Port + "_window"))
            {
                bool mine;
                try { mine = opening.WaitOne(20000); }
                catch (AbandonedMutexException) { mine = true; }
                try
                {
                    if (AppWindow.Show()) return;
                    HashSet<IntPtr> before = AppWindow.FindAll();
                    if (StartAppWindow(url)) AppWindow.MarkNew(before);
                }
                finally
                {
                    if (mine) opening.ReleaseMutex();
                }
            }
        }

        // False when it opened as an ordinary browser tab instead.
        private static bool StartAppWindow(string url)
        {
            try
            {
                string browser = FindBrowserExe();
                if (!string.IsNullOrEmpty(browser))
                {
                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = browser,
                        Arguments = "--app=" + url + " --window-size=1440,900",
                        UseShellExecute = false
                    };
                    Process.Start(psi);
                    return true;
                }
            }
            catch
            {
                // Fall back to default browser below.
            }
            OpenDefaultBrowser(url);
            return false;
        }

        public static void OpenDefaultBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
            catch { }
        }
    }

    // The app window belongs to Chrome or Edge, so it is recognized by a mark this launcher puts on it. The mark
    // stays until the window closes, and holds the port because each edition has its own window and notes.
    internal static class AppWindow
    {
        private const string Mark = "VerrieraNotesWindow";
        private static readonly IntPtr Ours = new IntPtr(int.Parse(Program.Port));
        private const int RestoreWindow = 9;

        private delegate bool EnumWindowsProc(IntPtr window, IntPtr param);

        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr window, string name);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr window, string name, IntPtr value);

        // Browser windows with only this app in them. An ordinary window also has the browser's name in its title.
        public static HashSet<IntPtr> FindAll()
        {
            HashSet<IntPtr> found = new HashSet<IntPtr>();
            EnumWindows(delegate(IntPtr window, IntPtr param)
            {
                StringBuilder text = new StringBuilder(64);
                if (!IsWindowVisible(window)) return true;
                GetClassName(window, text, text.Capacity);
                if (!text.ToString().StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)) return true;
                GetWindowText(window, text, text.Capacity);
                if (text.ToString() == "Verriera Notes") found.Add(window);
                return true;
            }, IntPtr.Zero);
            return found;
        }

        // Brings the open window to the front. False when there is none.
        public static bool Show()
        {
            IntPtr open = IntPtr.Zero;
            IntPtr unmarked = IntPtr.Zero;
            foreach (IntPtr window in FindAll())
            {
                IntPtr mark = GetProp(window, Mark);
                if (mark == Ours) open = window;
                else if (mark == IntPtr.Zero && unmarked == IntPtr.Zero) unmarked = window;
            }
            // Opened by an older launcher, or brought back by the browser after a restart. It is ours unless
            // another edition runs too: its window looks the same.
            if (open == IntPtr.Zero && unmarked != IntPtr.Zero && !Program.OtherEditionUp())
            {
                open = unmarked;
                SetProp(open, Mark, Ours);
            }
            if (open == IntPtr.Zero) return false;
            if (IsIconic(open)) ShowWindowAsync(open, RestoreWindow);
            SetForegroundWindow(open);
            return true;
        }

        // Marks the window that opens now. Until its page loads, the title is the address.
        public static void MarkNew(HashSet<IntPtr> before)
        {
            Stopwatch waited = Stopwatch.StartNew();
            while (waited.ElapsedMilliseconds < 15000)
            {
                foreach (IntPtr window in FindAll())
                {
                    if (!before.Contains(window) && SetProp(window, Mark, Ours)) return;
                }
                Thread.Sleep(150);
            }
        }
    }

    internal sealed class TrayApp : ApplicationContext
    {
        private static readonly string Url = Program.Url;
        private static readonly string ScreenPenExe = (Environment.GetEnvironmentVariable("VERRIERA_NOTES_SCREENPEN") ?? "").Trim();

        // Right after sign-in, or while Windows finishes an update, Python can need far longer than usual.
        // A server that stops early is reported at once, so this only limits one that is still starting.
        private const int StartTimeoutMs = 180000;

        private readonly string root;
        private readonly string logFile;
        private readonly Control ui = new Control();
        private readonly NotifyIcon tray;
        private readonly object procLock = new object();
        private Process serverProc;
        private string shutdownToken;
        private bool spawnedByUs;
        private bool exiting;

        public TrayApp(string root, bool trayOnly)
        {
            this.root = root;
            IntPtr uiHandle = ui.Handle; // Created here so that other threads can hand work to this one.
            string logDir = Path.Combine(Program.DataDir, "logs");
            Directory.CreateDirectory(logDir);
            this.logFile = Path.Combine(logDir, "server.log");
            try
            {
                // Keep the log from growing without end: a large one becomes server.old.log.
                FileInfo log = new FileInfo(logFile);
                string old = Path.Combine(logDir, "server.old.log");
                if (log.Exists && log.Length > 5 * 1024 * 1024)
                {
                    File.Delete(old);
                    log.MoveTo(old);
                }
            }
            catch { }

            Icon icon = LoadIcon();
            tray = new NotifyIcon
            {
                Icon = icon,
                Text = "Verriera Notes",
                Visible = true,
                ContextMenuStrip = BuildMenu()
            };
            tray.MouseClick += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) EnsureServerAndOpen(true);
            };

            ThreadPool.QueueUserWorkItem(delegate { Boot(trayOnly); });
        }

        private Icon LoadIcon()
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
                {
                    Icon assoc = Icon.ExtractAssociatedIcon(exePath);
                    if (assoc != null) return assoc;
                }
            }
            catch { }
            return SystemIcons.Application;
        }

        private ContextMenuStrip BuildMenu()
        {
            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openApp = new ToolStripMenuItem("Open Verriera Notes") { Font = new Font("Segoe UI", 9f, FontStyle.Bold) };
            openApp.Click += delegate { EnsureServerAndOpen(true); };
            menu.Items.Add(openApp);

            ToolStripMenuItem openTab = new ToolStripMenuItem("Open in Browser Tab");
            openTab.Click += delegate { EnsureServerAndOpen(false); };
            menu.Items.Add(openTab);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem vaultItem = new ToolStripMenuItem("Open Vault Folder");
            vaultItem.Click += delegate
            {
                string vault = Path.Combine(Program.DataDir, "vault");
                Directory.CreateDirectory(vault);
                try { Process.Start(new ProcessStartInfo { FileName = vault, UseShellExecute = true }); } catch { }
            };
            menu.Items.Add(vaultItem);

            if (!string.IsNullOrEmpty(ScreenPenExe) && File.Exists(ScreenPenExe))
            {
                ToolStripMenuItem penItem = new ToolStripMenuItem("Launch Desktop Screen Pen");
                penItem.Click += delegate
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = ScreenPenExe,
                            WorkingDirectory = Path.GetDirectoryName(ScreenPenExe)
                        });
                    }
                    catch { }
                };
                menu.Items.Add(penItem);
            }

            ToolStripMenuItem logItem = new ToolStripMenuItem("View Server Log");
            logItem.Click += delegate
            {
                if (!File.Exists(logFile)) File.WriteAllText(logFile, "");
                try { Process.Start(new ProcessStartInfo { FileName = logFile, UseShellExecute = true }); } catch { }
            };
            menu.Items.Add(logItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Restart Server");
            restartItem.Click += delegate
            {
                ThreadPool.QueueUserWorkItem(delegate
                {
                    StopRunningServer();
                    Thread.Sleep(400);
                    bool ready = StartServer() && WaitForOwnServer(StartTimeoutMs);
                    if (ready)
                        tray.ShowBalloonTip(2500, "Verriera Notes", "Server restarted and ready.", ToolTipIcon.Info);
                    else
                        tray.ShowBalloonTip(5000, "Verriera Notes", "The server did not restart. Open View Server Log for details.", ToolTipIcon.Warning);
                });
            };
            menu.Items.Add(restartItem);

            ToolStripMenuItem quitItem = new ToolStripMenuItem("Quit Verriera Notes");
            quitItem.Click += delegate { ExitApp(); };
            menu.Items.Add(quitItem);

            return menu;
        }

        private void Boot(bool trayOnly)
        {
            bool ready = Program.IsServerUp();
            if (!ready)
            {
                if (!StartServer()) return;
                ready = WaitForServer(StartTimeoutMs);
            }

            if (!ready)
            {
                string detail = ReadLogTail();
                MessageBox.Show(
                    "Verriera Notes could not start its local server on " + Url + ".\n\n" +
                    "Log file: " + logFile + "\n\n" + detail,
                    "Verriera Notes — Startup Error",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                ExitApp();
                return;
            }

            if (!trayOnly) Program.OpenAppWindow(Url);
        }

        private void EnsureServerAndOpen(bool appMode)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                if (!Program.IsServerUp())
                {
                    if (!StartServer() || !WaitForServer(StartTimeoutMs)) return;
                }
                if (appMode) Program.OpenAppWindow(Url);
                else Program.OpenDefaultBrowser(Url);
            });
        }

        private string ResolvePython()
        {
            if (Program.Standalone) return Path.Combine(root, "python", "python.exe");
            // 1. Portable venv created by Setup.cmd right next to Verriera Notes.exe (for shared copies)
            string localVenv = Path.Combine(root, ".venv", "Scripts", "python.exe");
            if (File.Exists(localVenv)) return localVenv;

            // 2. Optional custom interpreter path via explicit environment variable
            string envPy = Environment.GetEnvironmentVariable("VERRIERA_NOTES_PYTHON");
            if (!string.IsNullOrEmpty(envPy) && File.Exists(envPy)) return envPy;

            // 3. Fallback to system python in PATH
            return "python";
        }

        private bool StartServer()
        {
            string serverPy = Path.Combine(root, "server.py");
            if (!File.Exists(serverPy))
            {
                MessageBox.Show("Extract the entire ZIP first. Keep Verriera Notes.exe and the Files folder together. Missing file:\n" + serverPy, "Verriera Notes", MessageBoxButtons.OK, MessageBoxIcon.Error);
                ExitApp();
                return false;
            }

            lock (procLock)
            {
                if (serverProc != null && !serverProc.HasExited) return true;

                try
                {
                    AppendLog("\r\n=== Verriera Notes starting at " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ===\r\n");

                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = ResolvePython(),
                        Arguments = "\"" + serverPy + "\"",
                        WorkingDirectory = root,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8,
                        StandardErrorEncoding = Encoding.UTF8
                    };
                    shutdownToken = Guid.NewGuid().ToString("N");
                    psi.EnvironmentVariables["VERRIERA_NOTES_PORT"] = Program.Port;
                    psi.EnvironmentVariables["VERRIERA_NOTES_DATA"] = Program.DataDir;
                    psi.EnvironmentVariables["VERRIERA_NOTES_SHUTDOWN_TOKEN"] = shutdownToken;
                    psi.EnvironmentVariables["PYTHONUTF8"] = "1";
                    psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
                    psi.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";

                    Process proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (!string.IsNullOrEmpty(e.Data)) AppendLog(e.Data + "\r\n");
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (!string.IsNullOrEmpty(e.Data)) AppendLog("[stderr] " + e.Data + "\r\n");
                    };

                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    serverProc = proc;
                    spawnedByUs = true;
                    return true;
                }
                catch (Exception ex)
                {
                    AppendLog("[launch error] " + ex.Message + "\r\n");
                    MessageBox.Show("Failed to launch Python server:\n" + ex.Message, "Verriera Notes", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    ExitApp();
                    return false;
                }
            }
        }

        private bool WaitForServer(int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs && !exiting)
            {
                if (Program.IsServerUp()) return true;
                lock (procLock)
                {
                    if (spawnedByUs && serverProc != null && serverProc.HasExited) return false;
                }
                Thread.Sleep(250);
            }
            return Program.IsServerUp();
        }

        private void StopServer()
        {
            lock (procLock)
            {
                if (!spawnedByUs || serverProc == null) return;
                try
                {
                    if (!serverProc.HasExited)
                    {
                        RequestGracefulShutdown();
                        if (!serverProc.WaitForExit(3000))
                        {
                            serverProc.Kill();
                            serverProc.WaitForExit(2000);
                        }
                    }
                }
                catch { }
                finally
                {
                    try { serverProc.Dispose(); } catch { }
                    serverProc = null;
                    shutdownToken = null;
                    spawnedByUs = false;
                }
            }
        }

        // Stops the server for this data folder, also one this tray did not start
        // (an earlier launcher, or a server started by hand), using the control file it writes.
        private void StopRunningServer()
        {
            StopServer();
            if (!Program.IsServerUp()) return;
            string control = Path.Combine(Program.DataDir, "server-control.json");
            string text;
            try { text = File.ReadAllText(control, Encoding.UTF8); } catch { return; }
            Match pid = Regex.Match(text, "\"pid\"\\s*:\\s*(\\d+)");
            Match port = Regex.Match(text, "\"port\"\\s*:\\s*(\\d+)");
            Match token = Regex.Match(text, "\"token\"\\s*:\\s*\"([0-9A-Za-z_-]+)\"");
            if (!pid.Success || !token.Success || !port.Success || port.Groups[1].Value != Program.Port) return;
            Process proc;
            try { proc = Process.GetProcessById(int.Parse(pid.Groups[1].Value)); } catch { return; }
            using (proc)
            {
                try
                {
                    if (!proc.ProcessName.StartsWith("python", StringComparison.OrdinalIgnoreCase)) return;
                    SendShutdown(token.Groups[1].Value);
                    if (!proc.WaitForExit(5000))
                    {
                        AppendLog("[restart] Server did not stop in time; ending it.\r\n");
                        proc.Kill();
                        proc.WaitForExit(2000);
                    }
                }
                catch { }
            }
        }

        // Ready only when the server this tray just started answers, not an older one still on the port.
        private bool WaitForOwnServer(int timeoutMs)
        {
            if (!WaitForServer(timeoutMs)) return false;
            lock (procLock)
            {
                return spawnedByUs && serverProc != null && !serverProc.HasExited;
            }
        }

        private void RequestGracefulShutdown()
        {
            SendShutdown(shutdownToken);
        }

        private void SendShutdown(string token)
        {
            if (string.IsNullOrEmpty(token)) return;
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(Url + "/api/shutdown");
                req.Method = "POST";
                req.ContentLength = 0;
                req.Timeout = 1500;
                req.ReadWriteTimeout = 1500;
                req.Headers["X-Shutdown-Token"] = token;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    resp.Close();
                }
            }
            catch { }
        }

        private void AppendLog(string line)
        {
            try { File.AppendAllText(logFile, line, Encoding.UTF8); } catch { }
        }

        private string ReadLogTail()
        {
            try
            {
                if (!File.Exists(logFile)) return "";
                string text = File.ReadAllText(logFile, Encoding.UTF8);
                return text.Length > 700 ? text.Substring(text.Length - 700) : text;
            }
            catch { return ""; }
        }

        private void ExitApp()
        {
            if (exiting) return;
            exiting = true;
            StopRunningServer();
            // A launcher that hangs here would stay unseen and block every later start.
            Thread watchdog = new Thread(delegate()
            {
                Thread.Sleep(5000);
                Process.GetCurrentProcess().Kill();
            });
            watchdog.IsBackground = true;
            watchdog.Start();
            // The tray belongs to the window thread. Closing it from another one can deadlock.
            if (ui.InvokeRequired) ui.BeginInvoke(new MethodInvoker(CloseTray));
            else CloseTray();
        }

        private void CloseTray()
        {
            tray.Visible = false;
            tray.Dispose();
            ExitThread();
        }
    }
}
