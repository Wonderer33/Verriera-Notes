using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace VerrieraNotesLauncher
{
    internal static class Program
    {
        private const string Url = "http://127.0.0.1:4177";
        private const string HealthUrl = "http://127.0.0.1:4177/api/whisper/status";
        private const string MutexName = @"Local\VerrieraNotesDesktopLauncher_v1";

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                string root = ResolveRoot();
                if (!createdNew)
                {
                    // Already running in the tray: just open the app window again.
                    if (IsServerUp()) OpenAppWindow(Url);
                    else OpenDefaultBrowser(Url);
                    return;
                }

                bool noWindow = args.Length > 0 && string.Equals(args[0], "--tray", StringComparison.OrdinalIgnoreCase);
                Application.Run(new TrayApp(root, noWindow));
            }
        }

        private static string ResolveRoot()
        {
            string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(exeDir, "server.py"))) return exeDir;
            string parent = Directory.GetParent(exeDir) != null ? Directory.GetParent(exeDir).FullName : exeDir;
            if (File.Exists(Path.Combine(parent, "server.py"))) return parent;
            return exeDir;
        }

        public static bool IsServerUp()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(HealthUrl);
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

        public static void OpenAppWindow(string url)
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
                    return;
                }
            }
            catch
            {
                // Fall back to default browser below.
            }
            OpenDefaultBrowser(url);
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

    internal sealed class TrayApp : ApplicationContext
    {
        private const string Url = "http://127.0.0.1:4177";
        private static readonly string ScreenPenExe = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            "ScreenPen", "bin", "ScreenPen.exe"
        );

        private readonly string root;
        private readonly string logFile;
        private readonly NotifyIcon tray;
        private readonly object procLock = new object();
        private Process serverProc;
        private bool spawnedByUs;
        private bool exiting;

        public TrayApp(string root, bool trayOnly)
        {
            this.root = root;
            string logDir = Path.Combine(root, "logs");
            Directory.CreateDirectory(logDir);
            this.logFile = Path.Combine(logDir, "server.log");

            Icon icon = LoadIcon();
            tray = new NotifyIcon
            {
                Icon = icon,
                Text = "Verriera Notes — Second Brain Studio",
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
                using (Stream st = Assembly.GetExecutingAssembly().GetManifestResourceStream("verriera-notes.ico"))
                {
                    if (st != null) return new Icon(st);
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
                string vault = Path.Combine(root, "vault");
                Directory.CreateDirectory(vault);
                try { Process.Start(new ProcessStartInfo { FileName = vault, UseShellExecute = true }); } catch { }
            };
            menu.Items.Add(vaultItem);

            ToolStripMenuItem penItem = new ToolStripMenuItem("Launch Desktop Screen Pen");
            penItem.Enabled = File.Exists(ScreenPenExe);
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
                    StopServer();
                    Thread.Sleep(400);
                    StartServer();
                    WaitForServer(20000);
                    tray.ShowBalloonTip(2500, "Verriera Notes", "Server restarted and ready.", ToolTipIcon.Info);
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
                ready = WaitForServer(22000);
            }

            if (!ready)
            {
                string detail = ReadLogTail();
                MessageBox.Show(
                    "Verriera Notes could not start its local server on http://127.0.0.1:4177.\n\n" +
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
                    if (!StartServer() || !WaitForServer(20000)) return;
                }
                if (appMode) Program.OpenAppWindow(Url);
                else Program.OpenDefaultBrowser(Url);
            });
        }

        private string ResolvePython()
        {
            // 1. Portable venv created by Setup.cmd right next to Verriera Notes.exe (for shared copies)
            string localVenv = Path.Combine(root, ".venv", "Scripts", "python.exe");
            if (File.Exists(localVenv)) return localVenv;

            // 2. Optional custom interpreter path via env var or local python_path.txt (not included in share zip)
            string envPy = Environment.GetEnvironmentVariable("VERRIERA_NOTES_PYTHON");
            if (!string.IsNullOrEmpty(envPy) && File.Exists(envPy)) return envPy;

            string customPtr = Path.Combine(root, "python_path.txt");
            if (File.Exists(customPtr))
            {
                string line = File.ReadAllText(customPtr).Trim();
                if (!string.IsNullOrEmpty(line) && File.Exists(line)) return line;
            }

            // 3. Fallback to system python in PATH
            return "python";
        }

        private bool StartServer()
        {
            string serverPy = Path.Combine(root, "server.py");
            if (!File.Exists(serverPy))
            {
                MessageBox.Show("server.py was not found next to Verriera Notes.exe:\n" + serverPy, "Verriera Notes", MessageBoxButtons.OK, MessageBoxIcon.Error);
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
                    psi.EnvironmentVariables["VERRIERA_NOTES_PORT"] = "4177";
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
                        KillProcessTree(serverProc.Id);
                        serverProc.WaitForExit(3000);
                    }
                }
                catch { }
                finally
                {
                    try { serverProc.Dispose(); } catch { }
                    serverProc = null;
                    spawnedByUs = false;
                }
            }
        }

        private static void KillProcessTree(int pid)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = "taskkill.exe",
                    Arguments = "/T /F /PID " + pid,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(4000);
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
            StopServer();
            tray.Visible = false;
            tray.Dispose();
            ExitThread();
            Application.Exit();
        }
    }
}
