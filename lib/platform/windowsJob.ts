import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import crossSpawn from "cross-spawn";
import { removeTreeSync } from "./removeTree";

// The helper is compiled once per application process, with Windows' built-in
// PowerShell/.NET compiler. IntPtr/UIntPtr layouts work on both x64 and ARM64.
// No command is resumed unless Windows first accepts it into our unnamed job.
const HOST_SOURCE = String.raw`
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class SparkCommandJob {
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a,b,c,d,e,f; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT { public long a,b; public uint flags; public UIntPtr min,max; public uint active; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED_LIMIT { public BASIC_LIMIT basic; public IO_COUNTERS io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct STARTUPINFO { public int cb; public string reserved,desktop,title; public uint x,y,xSize,ySize,xChars,yChars,fill,flags; public ushort show,reservedBytes; public IntPtr reservedPtr,input,output,error; }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFO { public IntPtr process,thread; public uint pid,tid; }
  [StructLayout(LayoutKind.Sequential)] struct SECURITY { public int length; public IntPtr descriptor; [MarshalAs(UnmanagedType.Bool)] public bool inherit; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr security,string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref EXTENDED_LIMIT data,uint length);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out ACCOUNTING data,uint length,IntPtr returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUPINFOEX startup,out PROCESS_INFO info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess,IntPtr source,IntPtr targetProcess,out IntPtr target,uint access,bool inherit,uint options);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFileW(string name,uint access,uint share,ref SECURITY security,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SECURITY security,uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool WriteFile(IntPtr file,byte[] bytes,uint length,out uint written,IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  public sealed class Result { public bool Started,Assigned,Empty,Cancelled,TimedOut; public uint Pid; public int? ExitCode; public string Error=""; }
  static Exception Failure(string action) { return new Win32Exception(Marshal.GetLastWin32Error(),action); }
  static IntPtr DuplicateStd(int kind) {
    IntPtr result;
    if(!DuplicateHandle(GetCurrentProcess(),GetStdHandle(kind),GetCurrentProcess(),out result,0,true,2)) throw Failure("Duplicate standard output handle");
    return result;
  }
  static bool Drain(IntPtr job) {
    Stopwatch timer=Stopwatch.StartNew();
    do {
      ACCOUNTING accounting;
      if(!QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero)) throw Failure("Query job process count");
      if(accounting.active==0) return true;
      Thread.Sleep(20);
    } while(timer.ElapsedMilliseconds<5000);
    return false;
  }
  public static Result Run(string executable,string arguments,string cwd,int timeoutMs,string startedMarker,bool forwardInput) {
    Result result=new Result(); IntPtr job=IntPtr.Zero,input=IntPtr.Zero,inputWriter=IntPtr.Zero,output=IntPtr.Zero,error=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero;
    PROCESS_INFO process=new PROCESS_INFO(); bool attributesReady=false;
    int cancelled=0;
    // This pipe belongs only to the Node parent and launcher. The command gets
    // NUL stdin and an explicit handle allowlist, so descendants cannot keep it open.
    try {
      job=CreateJobObjectW(IntPtr.Zero,null); if(job==IntPtr.Zero) throw Failure("Create command job");
      EXTENDED_LIMIT limits=new EXTENDED_LIMIT(); limits.basic.flags=0x2000;
      if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT)))) throw Failure("Set kill-on-close job limit");
      SECURITY security=new SECURITY(); security.length=Marshal.SizeOf(typeof(SECURITY)); security.inherit=true;
      if(forwardInput) { if(!CreatePipe(out input,out inputWriter,ref security,0)) throw Failure("Create command stdin pipe"); }
      else { input=CreateFileW("NUL",0x80000000,3,ref security,3,0,IntPtr.Zero); if(input==new IntPtr(-1)) { input=IntPtr.Zero; throw Failure("Open command stdin"); } }
      Thread monitor=new Thread(delegate() {
        try {
          string line;
          while((line=Console.In.ReadLine())!=null) {
            if(!forwardInput || !line.StartsWith("input:",StringComparison.Ordinal)) break;
            byte[] bytes=Convert.FromBase64String(line.Substring(6)); uint written;
            if(!WriteFile(inputWriter,bytes,(uint)bytes.Length,out written,IntPtr.Zero) || written!=bytes.Length) break;
          }
        } catch {} Interlocked.Exchange(ref cancelled,1);
      });
      monitor.IsBackground=true; monitor.Start();
      output=DuplicateStd(-11); error=DuplicateStd(-12);
      IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
      attributes=Marshal.AllocHGlobal(size);
      if(!InitializeProcThreadAttributeList(attributes,1,0,ref size)) throw Failure("Initialize inherited handle list"); attributesReady=true;
      handles=Marshal.AllocHGlobal(3*IntPtr.Size);
      Marshal.WriteIntPtr(handles,0,input); Marshal.WriteIntPtr(handles,IntPtr.Size,output); Marshal.WriteIntPtr(handles,2*IntPtr.Size,error);
      if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) throw Failure("Restrict inherited command handles");
      STARTUPINFOEX startup=new STARTUPINFOEX(); startup.startup.cb=Marshal.SizeOf(typeof(STARTUPINFOEX)); startup.startup.flags=0x100;
      startup.startup.input=input; startup.startup.output=output; startup.startup.error=error; startup.attributes=attributes;
      if(Interlocked.CompareExchange(ref cancelled,0,0)!=0) { result.Cancelled=true; result.Empty=true; return result; }
      if(!CreateProcessW(executable,new StringBuilder(arguments),IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,cwd,ref startup,out process)) throw Failure("Create suspended command");
      result.Pid=process.pid;
      if(!AssignProcessToJobObject(job,process.process)) throw Failure("Assign suspended command to job"); result.Assigned=true;
      if(ResumeThread(process.thread)==0xffffffff) throw Failure("Resume contained command"); result.Started=true;
      // The pid, while the command runs: a background command reports it before it ends.
      Console.Error.WriteLine(startedMarker+process.pid); Console.Error.Flush();
      Stopwatch timer=Stopwatch.StartNew();
      while(true) {
        uint wait=WaitForSingleObject(process.process,25);
        if(wait==0) { uint code; if(!GetExitCodeProcess(process.process,out code)) throw Failure("Read command exit code"); result.ExitCode=unchecked((int)code); break; }
        if(wait==0xffffffff) throw Failure("Wait for command");
        if(Interlocked.CompareExchange(ref cancelled,0,0)!=0) { result.Cancelled=true; break; }
        if(timer.ElapsedMilliseconds>=timeoutMs) { result.TimedOut=true; break; }
      }
    } catch(Exception exception) { result.Error=exception.Message; }
    finally {
      try {
        if(result.Assigned) {
          if(!TerminateJobObject(job,1)) throw Failure("Terminate command job");
          result.Empty=Drain(job);
          if(!result.Empty) result.Error+=(result.Error.Length>0?"; ":"")+"Command job did not become empty within 5 seconds";
        } else if(process.process!=IntPtr.Zero) {
          // Assignment failure leaves a suspended process; it must never resume.
          if(!TerminateProcess(process.process,1) || WaitForSingleObject(process.process,5000)!=0) throw Failure("Terminate suspended command");
          result.Empty=true;
        } else { result.Empty=true; }
      } catch(Exception exception) { result.Error+=(result.Error.Length>0?"; ":"")+exception.Message; }
      // The job is never inherited. Unexpected launcher death closes its last
      // handle too, while a missing proof remains conservatively unknown in Node.
      if(job!=IntPtr.Zero) CloseHandle(job);
      if(process.thread!=IntPtr.Zero) CloseHandle(process.thread);
      if(process.process!=IntPtr.Zero) CloseHandle(process.process);
      if(input!=IntPtr.Zero) CloseHandle(input); if(output!=IntPtr.Zero) CloseHandle(output); if(error!=IntPtr.Zero) CloseHandle(error);
      if(inputWriter!=IntPtr.Zero) CloseHandle(inputWriter);
      if(attributesReady) DeleteProcThreadAttributeList(attributes);
      if(attributes!=IntPtr.Zero) Marshal.FreeHGlobal(attributes); if(handles!=IntPtr.Zero) Marshal.FreeHGlobal(handles);
    }
    return result;
  }
}`;

const powershell = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const encoded = (script: string) => ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
// The tool protocol reads UTF-8. Windows PowerShell otherwise uses an OEM code
// page for captured output and UTF-16 for > / Out-File, so a model's saved test
// diagnostics become unreadable to read_file. Explicit -Encoding still wins.
// Apply only to shell commands, not directly launched programs or the job host.
// No cmdlet here: to find one, PowerShell without a module analysis cache reads the
// installed modules, and it would do so before every command, even one that needs none.
const shellTextPrelude = String.raw`
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
$PSDefaultParameterValues['Out-File:Encoding']='utf8'
`;
// A clean app profile has no PowerShell module analysis cache. Load the host's
// own cmdlets by absolute manifest path rather than discovering installed modules.
const hostModules = String.raw`
$ErrorActionPreference='Stop'
foreach ($name in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility')) {
  Import-Module ([IO.Path]::Combine($PSHOME,'Modules',$name,($name+'.psd1')))
}
`;
let hostPromise: Promise<string> | undefined;

/** Compiled with the environment of the first command that needs it (lib/security/commandEnvironment.ts): it needs no key. */
function commandHost(env: NodeJS.ProcessEnv): Promise<string> {
  return hostPromise ??= new Promise((done, fail) => {
    const directory = mkdtempSync(join(tmpdir(), "spark-command-job-"));
    process.once("exit", () => { try { removeTreeSync(directory, { force: true }); } catch { /* A closing launcher may still hold its DLL. */ } });
    const source = join(directory, "Host.cs"), assembly = join(directory, "Host.dll");
    writeFileSync(source, HOST_SOURCE, { encoding: "utf8", mode: 0o600 });
    const compiler = spawn(powershell(), encoded(hostModules + "\nAdd-Type -Path $env:SPARK_JOB_SOURCE -OutputAssembly $env:SPARK_JOB_ASSEMBLY"), {
      windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
      env: { ...env, SPARK_JOB_SOURCE: source, SPARK_JOB_ASSEMBLY: assembly },
    });
    let errors = "";
    compiler.stderr.on("data", chunk => { errors = (errors + chunk.toString()).slice(-3000); });
    const timer = setTimeout(() => { compiler.kill(); fail(new Error("Windows command containment compiler timed out; command was not started.")); }, 20000);
    compiler.on("error", error => { clearTimeout(timer); fail(error); });
    compiler.on("close", code => { clearTimeout(timer); if (code === 0) done(assembly); else fail(new Error(`Windows command containment unavailable; command was not started. ${errors}`)); });
  });
}

type JobProof = { Started: boolean; Assigned: boolean; Empty: boolean; Cancelled: boolean; TimedOut: boolean; Pid: number; ExitCode: number | null; Error: string };
export type WindowsCommandResult = {
  exitCode: number | null; timedOut: boolean; cancelled: boolean; stdout: string; stderr: string;
  outputTruncated: boolean; terminationError: string;
  terminationProof?: { kind: "windows-job"; empty: true; primaryPid: number; started: boolean };
};

type CommandWatch = { program?: { executable: string; args: string[] }; onInput?: (send: (text: string) => Promise<void>) => void; onStart?: (pid: number) => void; onHost?: (pid: number) => void; onOutput?: (stream: "stdout" | "stderr", text: string) => void; onSpawn?: (killNow: () => void) => void };

const quoteProgramArg = (arg: string) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/** PowerShell's own streams in a CLIXML record, and how the console would print them; progress and information are left
 * out (Write-Host and Write-Information also reach stdout as text). */
const CLIXML_STREAMS: Record<string, string> = { error: "", warning: "WARNING: ", verbose: "VERBOSE: ", debug: "DEBUG: " };
const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };
const codePoint = (entity: string, raw: string) => {
  const value = entity[1] === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return value <= 0x10ffff ? String.fromCodePoint(value) : raw;
};
const fromXml = (text: string) => text
  .replace(/&(lt|gt|amp|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (raw, entity: string) => XML_ENTITIES[entity] ?? codePoint(entity, raw))
  // The serializer's own escapes, after the XML ones: _x000D__x000A_ is a line break, _x005F_ an underscore before an x.
  .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/**
 * Windows PowerShell started with -EncodedCommand (the launcher and every command) writes its own streams to a
 * redirected stderr as CLIXML: a "#< CLIXML" line at start, and <Objs> records at exit, a progress record ("Preparing
 * modules for first use.") on every run and error text with _x000D__x000A_ for line breaks. That was about 1.3 KB of
 * every command result, errors the model had to decode, and the first "output" a background command waited for. The
 * records become the text the console would print; native programs' stderr passes through unchanged.
 */
export function plainStderr(text: string): string {
  if (!text.includes("CLIXML") && !text.includes("<Objs")) return text;
  return text.replace(/^#< CLIXML\r?\n?/gm, "").replace(/<Objs\b[^>]*>([\s\S]*?)<\/Objs>/g, (_, body: string) => {
    let plain = "";
    for (const [, stream, value] of body.matchAll(/<S S="(\w+)">([^<]*)<\/S>/g)) {
      const prefix = CLIXML_STREAMS[stream.toLowerCase()];
      if (prefix === undefined) continue;
      // An error record is a line fragment with its own line break; the others are one message each.
      plain += prefix ? `${prefix}${fromXml(value)}\n` : fromXml(value);
    }
    return plain;
  });
}

/**
 * Lifetime containment, not a security sandbox: brokered/system-service work is outside this job.
 * The command never outlives this process: the launcher ends the job when its stdin closes, and the job is
 * killed with the launcher's last handle (kill-on-close), so even a killed app leaves nothing running.
 */
export async function runWindowsCommand(command: string, timeoutMs: number, root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, watch: CommandWatch = {}): Promise<WindowsCommandResult> {
  const empty: WindowsCommandResult = { exitCode: null, timedOut: false, cancelled: false, stdout: "", stderr: "", outputTruncated: false, terminationError: "" };
  let assembly: string;
  try { assembly = await commandHost(env); }
  catch (error) { return { ...empty, stderr: String(error), terminationProof: { kind: "windows-job", empty: true, primaryPid: 0, started: false } }; }
  if (signal?.aborted) return { ...empty, cancelled: true, terminationProof: { kind: "windows-job", empty: true, primaryPid: 0, started: false } };
  const nonce = randomBytes(24).toString("hex"), prefix = `__SPARK_JOB_${nonce}:`;
  const bootstrap = String.raw`
$ErrorActionPreference='Stop'
$assembly=$env:SPARK_JOB_ASSEMBLY; $nonce=$env:SPARK_JOB_NONCE; $arguments=$env:SPARK_JOB_ARGUMENTS; $deadline=[int]$env:SPARK_JOB_TIMEOUT; $executable=$env:SPARK_JOB_EXECUTABLE; $forwardInput=$env:SPARK_JOB_STDIN -eq '1'
Get-ChildItem Env:SPARK_JOB_* | Remove-Item
Add-Type -Path $assembly
$result=[SparkCommandJob]::Run($executable,$arguments,(Get-Location).Path,$deadline,('__SPARK_JOB_'+$nonce+':pid:'),$forwardInput)
$json=ConvertTo-Json -InputObject $result -Compress
[Console]::Error.WriteLine('__SPARK_JOB_'+$nonce+':'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
`;
  // The user command is encoded as data, never evaluated by the launcher itself.
  const parsed = watch.program ? crossSpawn._parse(watch.program.executable, watch.program.args, { cwd: root, env }) : undefined;
  const executable = parsed ? (parsed.options.windowsVerbatimArguments ? parsed.command : parsed.file || parsed.command) : powershell();
  const arguments_ = parsed ? `${quoteProgramArg(executable)} ${parsed.options.windowsVerbatimArguments ? parsed.args.join(" ") : parsed.args.map(quoteProgramArg).join(" ")}` : `"${powershell()}" ${encoded(shellTextPrelude + command).join(" ")}`;
  return new Promise(done => {
    const child = spawn(powershell(), encoded(hostModules + bootstrap), {
      cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...env, SPARK_JOB_ASSEMBLY: assembly, SPARK_JOB_NONCE: nonce, SPARK_JOB_ARGUMENTS: arguments_, SPARK_JOB_TIMEOUT: String(timeoutMs), SPARK_JOB_EXECUTABLE: executable, SPARK_JOB_STDIN: watch.onInput ? "1" : "0" },
    });
    const result = { ...empty }, decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    if (child.pid) watch.onHost?.(child.pid);
    watch.onInput?.(text => new Promise<void>((resolve, reject) => {
      if (signal?.aborted || child.stdin.destroyed || child.stdin.writableEnded) { reject(signal?.reason ?? new Error("The contained process input is closed.")); return; }
      child.stdin.write(`input:${Buffer.from(text).toString("base64")}\n`, error => error ? reject(error) : resolve());
    }));
    let stderrTail = "", proof: JobProof | undefined, abortTimer: ReturnType<typeof setTimeout> | undefined;
    const append = (kind: "stdout" | "stderr", text: string) => {
      if (text) watch.onOutput?.(kind, text);
      result[kind] += text;
      if (result[kind].length > 2 * 1024 * 1024) { result[kind] = result[kind].slice(0, 1024 * 1024) + result[kind].slice(-1024 * 1024); result.outputTruncated = true; }
    };
    const stderr = (text: string, final = false) => {
      stderrTail += text;
      let newline: number;
      while ((newline = stderrTail.indexOf("\n")) >= 0 || (final && stderrTail.length)) {
        const size = newline >= 0 ? newline + 1 : stderrTail.length, line = stderrTail.slice(0, size); stderrTail = stderrTail.slice(size);
        // A command may finish stderr without a newline; only consume our marker.
        const marker = line.indexOf(prefix);
        if (marker >= 0) {
          append("stderr", plainStderr(line.slice(0, marker)));
          const rest = line.slice(marker + prefix.length), started = /^pid:(\d+)\r?\n?/.exec(rest);
          if (started) { watch.onStart?.(Number(started[1])); append("stderr", plainStderr(rest.slice(started[0].length))); }
          else try { proof = JSON.parse(Buffer.from(rest.trim(), "base64").toString("utf8")); } catch { append("stderr", "Invalid Windows job completion proof.\n"); }
        } else append("stderr", plainStderr(line));
      }
      // A CLIXML record has no line break of its own: it may grow to 1 MiB before it is passed on undecoded.
      if (stderrTail.length > 65536 && (stderrTail.length > 1 << 20 || !stderrTail.includes("<Objs"))) { append("stderr", stderrTail.slice(0, -4096)); stderrTail = stderrTail.slice(-4096); }
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", decoders.stdout.write(chunk)));
    child.stderr.on("data", (chunk: Buffer) => stderr(decoders.stderr.write(chunk)));
    child.stdin.on("error", () => { /* Process may have exited during cancellation. */ });
    // Ending the launcher closes the job's only handle; kill-on-close then ends every process in it.
    watch.onSpawn?.(() => { try { child.kill(); } catch { /* Already gone. */ } });
    const forceClose = () => { child.kill(); child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); };
    const cancel = () => {
      result.cancelled = true;
      child.stdin.end("cancel\n");
      abortTimer ??= setTimeout(forceClose, 8000);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    // The native timeout starts after resume. This outer bound also covers a stuck launcher.
    const timer = setTimeout(() => { result.timedOut = true; forceClose(); }, timeoutMs + 15000);
    child.on("error", error => append("stderr", error.message));
    child.on("close", () => {
      clearTimeout(timer); if (abortTimer) clearTimeout(abortTimer);
      signal?.removeEventListener("abort", cancel);
      append("stdout", decoders.stdout.end()); stderr(decoders.stderr.end(), true);
      if (proof && proof.Empty === true && (!proof.Started || proof.Assigned === true)) {
        result.exitCode = proof.ExitCode;
        result.cancelled ||= proof.Cancelled; result.timedOut ||= proof.TimedOut;
        result.terminationProof = { kind: "windows-job", empty: true, primaryPid: proof.Pid, started: proof.Started };
        if (proof.Error) append("stderr", `\n${proof.Error}`);
      } else {
        result.terminationError = `Windows command job termination was not confirmed.${proof?.Error ? ` ${proof.Error}` : " The launcher ended without a verified empty job."}`;
      }
      done(result);
    });
  });
}
