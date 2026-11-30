import { spawn } from "node:child_process";

export interface ProcessSandboxResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/**
 * M05-E11 / M10-E05: Executes untrusted/sandboxed script in an isolated child OS process
 * with an empty environment (zero host secrets / DATABASE_URL / keys) and strict timeout.
 */
export function runInIsolatedOsProcess(input: {
  readonly code: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}): Promise<ProcessSandboxResult> {
  const timeoutMs = Math.max(50, Math.min(5000, input.timeoutMs ?? 1500));
  const maxOutputBytes = Math.max(256, Math.min(65536, input.maxOutputBytes ?? 16384));

  return new Promise((resolve) => {
    // Strip all environment variables so the child process cannot read host secrets.
    const child = spawn(process.execPath, ["-e", input.code], {
      env: {},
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
        }),
      );
    });
  });
}
