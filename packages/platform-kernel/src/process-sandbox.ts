import { spawn } from "node:child_process";

export interface ProcessSandboxResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly isolationMode: "node-permission" | "linux-container";
}

function runCommandWithTimeout(
  cmd: string,
  args: readonly string[],
  timeoutMs: number,
  maxOutputBytes: number,
  isolationMode: "node-permission" | "linux-container",
  hostEnv: NodeJS.ProcessEnv = {},
): Promise<ProcessSandboxResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, [...args], {
      env: hostEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < maxOutputBytes) {
        stdout += chunk.toString("utf8").slice(0, maxOutputBytes - stdout.length);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < maxOutputBytes) {
        stderr += chunk.toString("utf8").slice(0, maxOutputBytes - stderr.length);
      }
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(
        Object.freeze({
          ok: false,
          exitCode: -1,
          stdout: stdout.trim(),
          stderr: err.message,
          timedOut: false,
          isolationMode,
        }),
      );
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(
        Object.freeze({
          ok: !timedOut && code === 0,
          exitCode: code,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          timedOut,
          isolationMode,
        }),
      );
    });
  });
}

/**
 * M05-E11 / M10-E05: Executes untrusted/sandboxed script in an isolated child OS process
 * enforcing Node.js --permission (zero fs-write, zero child_process, zero worker_threads,
 * no unauthorized fs-read), stripped env, --max-old-space-size=64, and SIGKILL timeout.
 * Fails closed if Node --permission is unavailable.
 */
export function runInIsolatedOsProcess(input: {
  readonly code: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly allowedReadPaths?: readonly string[];
}): Promise<ProcessSandboxResult> {
  const timeoutMs = Math.max(50, Math.min(5000, input.timeoutMs ?? 1500));
  const maxOutputBytes = Math.max(256, Math.min(65536, input.maxOutputBytes ?? 16384));

  const args: string[] = [
    "--permission",
    "--max-old-space-size=64",
  ];
  for (const readPath of input.allowedReadPaths ?? []) {
    args.push(`--allow-fs-read=${readPath}`);
  }
  args.push("-e", input.code);

  return runCommandWithTimeout(process.execPath, args, timeoutMs, maxOutputBytes, "node-permission");
}

/**
 * M05-E11 / M10-E05: Executes untrusted script inside an isolated Linux container
 * (--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=16).
 * Fails closed if container isolation is unavailable.
 */
export function runInLinuxContainerSandbox(input: {
  readonly code: string;
  readonly image?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}): Promise<ProcessSandboxResult> {
  const timeoutMs = Math.max(200, Math.min(15000, input.timeoutMs ?? 8000));
  const maxOutputBytes = Math.max(256, Math.min(65536, input.maxOutputBytes ?? 16384));
  const image = input.image ?? "node:24-bookworm-slim";

  const dockerArgs = [
    "run",
    "--rm",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=16",
    "--memory=128m",
    "--cpus=0.5",
    "--user=nobody",
    image,
    "node",
    "--permission",
    "-e",
    input.code,
  ];
  return runCommandWithTimeout("docker", dockerArgs, timeoutMs, maxOutputBytes, "linux-container", process.env);
}
