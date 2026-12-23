param([int]$RelayPid)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using H = System.IntPtr;

public static class TerminalHost {
    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public H reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, count;
        public H bytes, input, output, error, attributes;
    }
    struct Child { public H process, thread; public int pid, tid; }
    struct Limits {
        public long processTime, jobTime;
        public int flags;
        public H min, max;
        public int active;
        public H affinity;
        public int priority, scheduling;
        public ulong a,b,c,d,e,f;
        public H processMemory, jobMemory, peakProcess, peakJob;
    }
    public class Message {
        public string type, command, cwd, data;
        public int cols, rows;
        public int Size() {
            if (cols < 1 || rows < 1 || cols > 32767 || rows > 32767) throw new InvalidDataException();
            return cols | (rows << 16);
        }
    }
    const string K = "kernel32.dll";
    [DllImport(K, SetLastError=true)] static extern bool CreatePipe(out H read, out H write, H security, int size);
    [DllImport(K)] static extern int CreatePseudoConsole(int size, H input, H output, int flags, out H console);
    [DllImport(K)] static extern int ResizePseudoConsole(H console, int size);
    [DllImport(K)] static extern void ClosePseudoConsole(H console);
    [DllImport(K, SetLastError=true)] static extern H CreateJobObjectW(H security, H name);
    [DllImport(K, SetLastError=true)] static extern bool SetInformationJobObject(H job, int kind, ref Limits limits, int size);
    [DllImport(K, SetLastError=true)] static extern bool InitializeProcThreadAttributeList(H list, int count, int flags, ref H size);
    [DllImport(K, SetLastError=true)] static extern bool UpdateProcThreadAttribute(H list, int flags, H key, H value, H size, H old, H length);
    [DllImport(K)] static extern void DeleteProcThreadAttributeList(H list);
    [DllImport(K, CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessW(string file, StringBuilder command, H ps, H ts, bool inherit, int flags,
        H env, string cwd, ref Startup startup, out Child child);
    [DllImport(K, SetLastError=true)] static extern bool ReadFile(H file, byte[] data, int length, out int count, H overlapped);
    [DllImport(K, SetLastError=true)] static extern bool WriteFile(H file, byte[] data, int length, out int count, H overlapped);
    [DllImport(K, SetLastError=true)] static extern uint WaitForSingleObject(H handle, uint timeout);
    [DllImport(K, SetLastError=true)] static extern bool GetExitCodeProcess(H process, out uint code);
    [DllImport(K)] static extern bool CloseHandle(H handle);

    static readonly H Z = H.Zero;
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static readonly StreamReader input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
    static readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), Encoding.ASCII) { AutoFlush = true };
    static H console, writer, reader, job;
    static readonly object gate = new object();
    static volatile bool ending;
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static void Fail(Exception e) {
        Console.Error.WriteLine(e.Message);
        Process.GetCurrentProcess().Kill();
    }
    static void StopJob() {
        H handle = Interlocked.Exchange(ref job, Z);
        if (handle != Z) CloseHandle(handle);
    }
    static Child Start(Message m, H job) {
        H size = Z, pointer = Marshal.AllocHGlobal(H.Size);
        Marshal.WriteIntPtr(pointer, job);
        InitializeProcThreadAttributeList(Z, 2, 0, ref size);
        Startup s = new Startup();
        s.size = Marshal.SizeOf(s);
        s.flags = 0x100; // Ne pas reprendre les flux JSON de PowerShell.
        s.attributes = Marshal.AllocHGlobal(size);
        Check(InitializeProcThreadAttributeList(s.attributes, 2, 0, ref size));
        try {
            // PSEUDOCONSOLE et JOB_LIST : inscription atomique, avant le premier pas.
            H n = new H(H.Size);
            Check(UpdateProcThreadAttribute(s.attributes, 0, new H(0x20016), console, n, Z, Z));
            Check(UpdateProcThreadAttribute(s.attributes, 0, new H(0x2000D), pointer, n, Z, Z));
            Child child;
            Check(CreateProcessW(null, new StringBuilder(m.command), Z, Z, false, 0x80000, Z, m.cwd, ref s, out child));
            CloseHandle(child.thread);
            return child;
        } finally {
            DeleteProcThreadAttributeList(s.attributes);
            Marshal.FreeHGlobal(s.attributes);
            Marshal.FreeHGlobal(pointer);
        }
    }
    static void Receive() {
        try {
            string line;
            while ((line = input.ReadLine()) != null) {
                Message m = json.Deserialize<Message>(line);
                if (m.type == "resize") {
                    lock (gate) {
                        if (ending) return;
                        Marshal.ThrowExceptionForHR(ResizePseudoConsole(console, m.Size()));
                    }
                } else if (m.type == "write") {
                    byte[] data = Convert.FromBase64String(m.data);
                    int count;
                    Check(WriteFile(writer, data, data.Length, out count, Z) && count == data.Length);
                } else throw new InvalidDataException();
            }
            StopJob();
        } catch (Exception e) { if (!ending) Fail(e); }
    }
    static void Drain() {
        try {
            byte[] data = new byte[32768];
            int count;
            while (ReadFile(reader, data, data.Length, out count, Z)) {
                if (count == 0) return;
                output.WriteLine("{\"data\":\"" + Convert.ToBase64String(data, 0, count) + "\"}");
            }
            int error = Marshal.GetLastWin32Error();
            if (error != 109) throw new Win32Exception(error);
        } catch (Exception e) { Fail(e); }
    }
    public static void Run(int pid) {
        // Surveille Relay meme si une ecriture dans le terminal bloque.
        Process relay = Process.GetProcessById(pid);
        new Thread(() => { relay.WaitForExit(); Process.GetCurrentProcess().Kill(); }) { IsBackground = true }.Start();
        Message m = json.Deserialize<Message>(input.ReadLine());
        job = CreateJobObjectW(Z, Z);
        Check(job != Z);
        Limits limits = new Limits { flags = 0x2000 }; // KILL_ON_JOB_CLOSE
        Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
        H read, write;
        Check(CreatePipe(out read, out writer, Z, 0));
        Check(CreatePipe(out reader, out write, Z, 0));
        Marshal.ThrowExceptionForHR(CreatePseudoConsole(m.Size(), read, write, 0, out console));
        CloseHandle(read);
        CloseHandle(write);
        Thread drain = new Thread(Drain) { IsBackground = true };
        drain.Start();
        Child child = Start(m, job);
        new Thread(Receive) { IsBackground = true }.Start();
        Check(WaitForSingleObject(child.process, uint.MaxValue) == 0);
        uint code;
        Check(GetExitCodeProcess(child.process, out code));
        ending = true;
        CloseHandle(child.process);
        StopJob();
        // ClosePseudoConsole peut attendre que la sortie soit lue.
        lock (gate) ClosePseudoConsole(console);
        drain.Join();
        CloseHandle(reader);
        output.WriteLine("{\"code\":" + code + "}");
    }
}
'@
[TerminalHost]::Run($RelayPid)
