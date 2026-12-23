$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class RelayJob {
    const string K = "kernel32.dll";
    [DllImport(K, SetLastError=true, CharSet=CharSet.Unicode)]
    static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport(K, SetLastError=true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int type, byte[] info, int size);
    [DllImport(K, SetLastError=true)]
    static extern bool QueryInformationJobObject(SafeFileHandle job, int type, [Out] byte[] info, int size, IntPtr length);
    [DllImport(K, SetLastError=true)]
    static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeFileHandle child);
    [DllImport(K, SetLastError=true)]
    static extern bool TerminateJobObject(SafeFileHandle job, uint code);
    [DllImport(K, SetLastError=true)]
    static extern SafeFileHandle OpenProcess(int rights, bool inherit, int pid);
    [DllImport(K, SetLastError=true)]
    static extern bool GetProcessTimes(SafeFileHandle child, out long born, out long exit, out long kernel, out long user);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(SafeFileHandle child, int type, [Out] IntPtr[] info, int size, out int length);

    public static SafeFileHandle Attach(int pid, int parent, long from, long until) {
        // PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA | PROCESS_TERMINATE
        using (var child = OpenProcess(0x501, false, pid)) {
            if (child.IsInvalid) throw new Win32Exception();
            long born, exit, kernel, user;
            if (!GetProcessTimes(child, out born, out exit, out kernel, out user)) throw new Win32Exception();
            long ms = (born - 116444736000000000L) / 10000;
            var basic = new IntPtr[6];
            int length;
            if (NtQueryInformationProcess(child, 0, basic, basic.Length * IntPtr.Size, out length) != 0 ||
                basic[5].ToInt64() != parent || ms < from || ms > until || exit != 0)
                throw new Exception("Parent ou date de creation du processus incorrect.");

            var job = CreateJobObject(IntPtr.Zero, null);
            if (job.IsInvalid) throw new Win32Exception();
            try {
                // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, LimitFlags = KILL_ON_JOB_CLOSE.
                var limits = new byte[IntPtr.Size == 8 ? 144 : 112];
                BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
                if (!SetInformationJobObject(job, 9, limits, limits.Length)) throw new Win32Exception();
                // Un groupe neuf et vide peut devenir un sous-groupe du groupe existant.
                if (!AssignProcessToJobObject(job, child)) throw new Win32Exception();
                return job;
            } catch { job.Dispose(); throw; }
        }
    }

    public static uint Count(SafeFileHandle job) {
        // ActiveProcesses dans JOBOBJECT_BASIC_ACCOUNTING_INFORMATION.
        var info = new byte[48];
        if (!QueryInformationJobObject(job, 1, info, info.Length, IntPtr.Zero)) throw new Win32Exception();
        return BitConverter.ToUInt32(info, 40);
    }

    public static void Kill(SafeFileHandle job) {
        if (!TerminateJobObject(job, 1)) throw new Win32Exception();
        var timer = System.Diagnostics.Stopwatch.StartNew();
        while (Count(job) != 0) {
            if (timer.ElapsedMilliseconds >= 5000) throw new TimeoutException("Groupe encore actif apres 5 s.");
            System.Threading.Thread.Sleep(10);
        }
    }
}
'@

$groups = @{}
[Console]::WriteLine('{"id":0,"value":0}')
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        $request = ConvertFrom-Json -InputObject $line
        $key = [int]$request.group
        $reply = @{ id = $request.id }
        try {
            switch ($request.op) {
                'attach' {
                    $groups[$key] = [RelayJob]::Attach($request.pid, $request.parent, $request.from, $request.until)
                    $reply.value = 0
                }
                'count' { $reply.value = [RelayJob]::Count($groups[$key]) }
                'kill' {
                    [RelayJob]::Kill($groups[$key])
                    $groups[$key].Dispose()
                    $groups.Remove($key)
                    $reply.value = 0
                }
                default { throw 'Operation inconnue.' }
            }
        } catch { $reply.error = $_.Exception.GetBaseException().Message }
        [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $reply))
    }
} finally {
    foreach ($group in $groups.Values) { $group.Dispose() }
}
