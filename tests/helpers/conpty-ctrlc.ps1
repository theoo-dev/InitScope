<#
.SYNOPSIS
    Automated Win32 ConPTY Ctrl+C verification helper for InitScope launcher tests.

.DESCRIPTION
    Starts a real interactive PowerShell session attached to a Win32 pseudo-console
    (CreatePseudoConsole with STARTF_USESTDHANDLES and null std handles so it works
    even under redirected CI pipes), registers Raw CLI Mode via launcher.ps1, sends
    real Ctrl+C (0x03) bytes to:
      1. Active `initscope --interactive` (via global:initscope)
      2. Active cooked-mode Node.js child process (Win32 CTRL_C_EVENT)
      3. Idle PowerShell prompt
    and verifies subsequent `initscope --version` succeeds after each interruption.
    Emits a single JSON result object on stdout.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ShellCommand,
    [Parameter(Mandatory = $true)][string]$LauncherPath,
    [Parameter(Mandatory = $true)][string]$CacheRoot,
    [Parameter(Mandatory = $true)][string]$ReleasesApiUrl,
    [Parameter(Mandatory = $true)][string]$Modulus,
    [Parameter(Mandatory = $true)][string]$Exponent
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$nativeCode = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public sealed class InitScopeConPtyResult {
    public bool RawRegistered;
    public bool InteractiveStarted;
    public bool InteractiveExited;
    public int InteractiveCtrlCExit = -1;
    public string PostInteractiveVersion = "";
    public int PostInteractiveExit = -1;
    public bool CookedStarted;
    public bool CookedAlive;
    public string CookedVersion = "";
    public int CookedExit = -1;
    public bool IdleAlive;
    public string IdleVersion = "";
    public int IdleExit = -1;
    public bool ShellExited;
    public string ReaderNote = "";
    public string RawTail = "";
}

public static class InitScopeConPtyRunner {
    [StructLayout(LayoutKind.Sequential)] struct COORD { public short X; public short Y; }
    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES {
        public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
        public int cb; public IntPtr lpReserved; public IntPtr lpDesktop; public IntPtr lpTitle;
        public int dwX; public int dwY; public int dwXSize; public int dwYSize;
        public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
        public int dwFlags; public short wShowWindow; public short cbReserved2;
        public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFOEX {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION {
        public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId;
    }

    const int PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const int STARTF_USESTDHANDLES = 0x00000100;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out SafeFileHandle hReadPipe, out SafeFileHandle hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, int nSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern int CreatePseudoConsole(COORD size, SafeFileHandle hInput, SafeFileHandle hOutput, uint dwFlags, out IntPtr phPC);
    [DllImport("kernel32.dll")]
    static extern void ClosePseudoConsole(IntPtr hPC);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(SafeFileHandle hFile, byte[] lpBuffer, uint nNumberOfBytesToRead, out uint lpNumberOfBytesRead, IntPtr lpOverlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteFile(SafeFileHandle hFile, byte[] lpBuffer, uint nNumberOfBytesToWrite, out uint lpNumberOfBytesWritten, IntPtr lpOverlapped);

    static readonly Regex AnsiRe = new Regex(@"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b\][^\x1b]*\x1b\\", RegexOptions.Compiled);

    static string PsQuote(string value) {
        return "'" + value.Replace("'", "''") + "'";
    }

    static string ExtractValue(string text, string key) {
        var m = Regex.Match(text, Regex.Escape(key) + @"=([^\r\n]+)");
        return m.Success ? m.Groups[1].Value.Trim() : "";
    }

    static int ExtractInt(string text, string key) {
        int val;
        return int.TryParse(ExtractValue(text, key), out val) ? val : -1;
    }

    public static InitScopeConPtyResult Run(
        string shellCommand,
        string launcherPath,
        string cacheRoot,
        string releasesApiUrl,
        string modulus,
        string exponent
    ) {
        var result = new InitScopeConPtyResult();
        var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = false };
        SafeFileHandle ptyInRead = null;
        SafeFileHandle ptyInWrite = null;
        SafeFileHandle ptyOutRead = null;
        SafeFileHandle ptyOutWrite = null;
        IntPtr hPC = IntPtr.Zero;
        IntPtr attrList = IntPtr.Zero;
        bool attrListInitialized = false;
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
        Thread readerThread = null;
        var output = new StringBuilder();
        var inLock = new object();
        bool stopping = false;

        try {
            if (!CreatePipe(out ptyInRead, out ptyInWrite, ref sa, 0)) {
                throw new InvalidOperationException("CreatePipe (in) failed: " + Marshal.GetLastWin32Error());
            }
            if (!CreatePipe(out ptyOutRead, out ptyOutWrite, ref sa, 0)) {
                throw new InvalidOperationException("CreatePipe (out) failed: " + Marshal.GetLastWin32Error());
            }

            int hr = CreatePseudoConsole(new COORD { X = 120, Y = 30 }, ptyInRead, ptyOutWrite, 0, out hPC);
            if (hr != 0) {
                throw new InvalidOperationException("CreatePseudoConsole failed with HRESULT " + hr);
            }
            ptyInRead.Dispose();
            ptyInRead = null;
            ptyOutWrite.Dispose();
            ptyOutWrite = null;

            IntPtr attrSize = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
            if (attrSize == IntPtr.Zero) {
                throw new InvalidOperationException("InitializeProcThreadAttributeList returned zero size: " + Marshal.GetLastWin32Error());
            }
            attrList = Marshal.AllocHGlobal(attrSize);
            if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize)) {
                throw new InvalidOperationException("InitializeProcThreadAttributeList failed: " + Marshal.GetLastWin32Error());
            }
            attrListInitialized = true;
            if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hPC, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) {
                throw new InvalidOperationException("UpdateProcThreadAttribute failed: " + Marshal.GetLastWin32Error());
            }

            var si = new STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            // Force ConPTY console handles even when the host test runner redirects stdio.
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.lpAttributeList = attrList;
            var cmd = new StringBuilder(shellCommand);
            if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, false, EXTENDED_STARTUPINFO_PRESENT, IntPtr.Zero, null, ref si, out pi)) {
                throw new InvalidOperationException("CreateProcessW failed: " + Marshal.GetLastWin32Error());
            }

            Action<byte[], bool> sendBytes = (bytes, allowClosed) => {
                lock (inLock) {
                    if (stopping || ptyInWrite == null || ptyInWrite.IsClosed) {
                        if (allowClosed) {
                            return;
                        }
                        throw new InvalidOperationException("ConPTY input pipe is closed.");
                    }
                    int offset = 0;
                    while (offset < bytes.Length) {
                        byte[] slice = offset == 0 ? bytes : new byte[bytes.Length - offset];
                        if (offset > 0) {
                            Buffer.BlockCopy(bytes, offset, slice, 0, slice.Length);
                        }
                        uint written;
                        if (!WriteFile(ptyInWrite, slice, (uint)slice.Length, out written, IntPtr.Zero)) {
                            int err = Marshal.GetLastWin32Error();
                            if (allowClosed && stopping) {
                                return;
                            }
                            throw new IOException("WriteFile to ConPTY input failed: win32=" + err);
                        }
                        if (written == 0) {
                            throw new IOException("WriteFile to ConPTY input wrote 0 bytes.");
                        }
                        offset += (int)written;
                    }
                }
            };
            Action<string> send = (text) => sendBytes(Encoding.UTF8.GetBytes(text), false);
            Action<string> sendBestEffort = (text) => sendBytes(Encoding.UTF8.GetBytes(text), true);

            readerThread = new Thread(() => {
                try {
                    byte[] buf = new byte[4096];
                    var decoder = Encoding.UTF8.GetDecoder();
                    uint read;
                    while (ReadFile(ptyOutRead, buf, (uint)buf.Length, out read, IntPtr.Zero) && read > 0) {
                        int charCount = decoder.GetCharCount(buf, 0, (int)read, false);
                        char[] chars = new char[charCount];
                        decoder.GetChars(buf, 0, (int)read, chars, 0, false);
                        string chunk = new string(chars);
                        if (chunk.Contains("\x1b[6n")) {
                            sendBestEffort("\x1b[1;1R");
                        }
                        string clean = AnsiRe.Replace(chunk, "");
                        lock (output) {
                            output.Append(clean);
                        }
                    }
                } catch (Exception ex) {
                    result.ReaderNote = ex.GetType().Name + ": " + ex.Message;
                }
            });
            readerThread.IsBackground = true;
            readerThread.Start();

            Func<string, int, bool> waitFor = (marker, timeoutMs) => {
                var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
                while (DateTime.UtcNow < deadline) {
                    lock (output) {
                        if (output.ToString().Contains(marker)) {
                            return true;
                        }
                    }
                    Thread.Sleep(50);
                }
                return false;
            };

            Func<string> snapshot = () => {
                lock (output) { return output.ToString(); }
            };

            if (!waitFor("PS ", 15000)) {
                result.RawTail = snapshot();
                return result;
            }

            string registerCmd = string.Format(
                "& {0} -CacheRoot {1} -ReleasesApiUrl {2} -Mode raw -TestPublicKeyModulusBase64Url {3} -TestPublicKeyExponentBase64Url {4} -AllowLoopbackForTesting\r",
                PsQuote(launcherPath),
                PsQuote(cacheRoot),
                PsQuote(releasesApiUrl),
                PsQuote(modulus),
                PsQuote(exponent)
            );
            send(registerCmd);
            send("Write-Output ('RAW' + '_REG=' + (Test-Path 'Function:\\initscope'))\r");
            result.RawRegistered = waitFor("RAW_REG=True", 30000);

            if (result.RawRegistered) {
                // 1. Real Ctrl+C (0x03) against active `initscope --interactive` (raw terminal mode).
                send("initscope --interactive\r");
                result.InteractiveStarted = waitFor("Scan a Local Project", 15000);
                if (result.InteractiveStarted) {
                    Thread.Sleep(150);
                    sendBytes(new byte[] { 3 }, false);
                    Thread.Sleep(500);
                }
                send("Write-Output ('INT' + '_EXIT=' + $LASTEXITCODE)\r");
                result.InteractiveExited = waitFor("INT_EXIT=", 10000);
                send("Write-Output ('POST' + '_VER=' + (initscope --version)); Write-Output ('POST' + '_EXIT=' + $LASTEXITCODE)\r");
                waitFor("POST_EXIT=", 15000);

                // 2. Real Ctrl+C (0x03 -> Win32 CTRL_C_EVENT) against cooked-mode child process.
                send("& $global:__InitScopeSessionState.RuntimeExe -e \"console.log('COOKED' + '_STARTED'); setInterval(() => {}, 1000);\"\r");
                result.CookedStarted = waitFor("COOKED_STARTED", 15000);
                if (result.CookedStarted) {
                    Thread.Sleep(150);
                    sendBytes(new byte[] { 3 }, false);
                    Thread.Sleep(500);
                }
                send("Write-Output ('COOKED' + '_ALIVE=True')\r");
                result.CookedAlive = waitFor("COOKED_ALIVE=True", 10000);
                send("Write-Output ('COOKED' + '_VER=' + (initscope --version)); Write-Output ('COOKED' + '_EXIT=' + $LASTEXITCODE)\r");
                waitFor("COOKED_EXIT=", 15000);

                // 3. Real Ctrl+C (0x03) at idle PowerShell prompt preserves normal session behavior.
                sendBytes(new byte[] { 3 }, false);
                Thread.Sleep(300);
                send("Write-Output ('IDLE' + '_ALIVE=True')\r");
                result.IdleAlive = waitFor("IDLE_ALIVE=True", 10000);
                send("Write-Output ('IDLE' + '_VER=' + (initscope --version)); Write-Output ('IDLE' + '_EXIT=' + $LASTEXITCODE)\r");
                waitFor("IDLE_EXIT=", 15000);
            }

            send("exit 0\r");
            result.ShellExited = (WaitForSingleObject(pi.hProcess, 8000) == 0);
            if (!result.ShellExited) {
                TerminateProcess(pi.hProcess, 1);
            }

            string captured = snapshot();
            result.InteractiveCtrlCExit = ExtractInt(captured, "INT_EXIT");
            result.PostInteractiveVersion = ExtractValue(captured, "POST_VER");
            result.PostInteractiveExit = ExtractInt(captured, "POST_EXIT");
            result.CookedVersion = ExtractValue(captured, "COOKED_VER");
            result.CookedExit = ExtractInt(captured, "COOKED_EXIT");
            result.IdleVersion = ExtractValue(captured, "IDLE_VER");
            result.IdleExit = ExtractInt(captured, "IDLE_EXIT");
            result.RawTail = captured.Length > 1500 ? captured.Substring(captured.Length - 1500) : captured;
            return result;
        } finally {
            lock (inLock) {
                stopping = true;
            }
            if (pi.hProcess != IntPtr.Zero && WaitForSingleObject(pi.hProcess, 0) != 0) {
                if (!TerminateProcess(pi.hProcess, 1) && string.IsNullOrEmpty(result.ReaderNote)) {
                    result.ReaderNote = "TerminateProcess failed: win32=" + Marshal.GetLastWin32Error();
                }
            }
            if (hPC != IntPtr.Zero) {
                ClosePseudoConsole(hPC);
            }
            if (readerThread != null) {
                readerThread.Join(2000);
            }
            lock (inLock) {
                if (ptyInWrite != null) {
                    ptyInWrite.Dispose();
                }
            }
            if (ptyOutRead != null) {
                ptyOutRead.Dispose();
            }
            if (ptyInRead != null) {
                ptyInRead.Dispose();
            }
            if (ptyOutWrite != null) {
                ptyOutWrite.Dispose();
            }
            if (attrListInitialized) {
                DeleteProcThreadAttributeList(attrList);
            }
            if (attrList != IntPtr.Zero) {
                Marshal.FreeHGlobal(attrList);
            }
            if (pi.hThread != IntPtr.Zero) {
                CloseHandle(pi.hThread);
            }
            if (pi.hProcess != IntPtr.Zero) {
                CloseHandle(pi.hProcess);
            }
        }
    }
}
'@

if (-not ('InitScopeConPtyRunner' -as [type])) {
    Add-Type -TypeDefinition $nativeCode
}
$res = [InitScopeConPtyRunner]::Run($ShellCommand, $LauncherPath, $CacheRoot, $ReleasesApiUrl, $Modulus, $Exponent)
$res | ConvertTo-Json -Compress
