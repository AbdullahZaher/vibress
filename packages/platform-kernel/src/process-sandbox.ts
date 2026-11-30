import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export interface ProcessSandboxResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly isolationMode: "node-permission" | "linux-container";
}

type Mode = ProcessSandboxResult["isolationMode"];

function failure(mode: Mode, stderr: string): ProcessSandboxResult {
  return Object.freeze({ ok: false, exitCode: -1, stdout: "", stderr, timedOut: false, isolationMode: mode });
}

function bound(value: number | undefined, min: number, max: number, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}

function runCommandWithTimeout(
  cmd: string,
  args: readonly string[],
  timeoutMs: number,
  maxOutputBytes: number,
  isolationMode: Mode,
  hostEnv: NodeJS.ProcessEnv = {},
  input?: string,
  signal?: AbortSignal,
): Promise<ProcessSandboxResult> {
  if (signal?.aborted) return Promise.resolve(failure(isolationMode, "SANDBOX_CANCELLED"));
  return new Promise((resolve) => {
    const child = spawn(cmd, [...args], { env: hostEnv, stdio: ["pipe", "pipe", "pipe"] });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    let outputBytes = 0;
    let errorBytes = 0;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const cancel = () => { cancelled = true; child.kill("SIGKILL"); };
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    const finish = (result: ProcessSandboxResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resolve(Object.freeze(result));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdin.on("error", () => { /* Early child exit may close stdin. */ });
    child.stdin.end(input);
    child.stdout.on("data", (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, maxOutputBytes - outputBytes));
      if (kept.length) { output.push(Buffer.from(kept)); outputBytes += kept.length; }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, maxOutputBytes - errorBytes));
      if (kept.length) { errors.push(Buffer.from(kept)); errorBytes += kept.length; }
    });
    child.once("error", (err) => finish(failure(isolationMode, err.message)));
    child.once("close", (code) => finish({
      ok: !cancelled && !timedOut && code === 0,
      exitCode: code,
      stdout: Buffer.concat(output).toString("utf8").trim(),
      stderr: cancelled ? "SANDBOX_CANCELLED" : Buffer.concat(errors).toString("utf8").trim(),
      timedOut,
      isolationMode,
    }));
  });
}

/** Trusted first-party diagnostics only. Node permissions are not a security
 * boundary for malicious code. Never derive trustedCode from a client request.
 */
export function runInIsolatedOsProcess(input: {
  readonly code: string;
  readonly trustedCode?: true;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly allowedReadPaths?: readonly string[];
}): Promise<ProcessSandboxResult> {
  if (input.trustedCode !== true) return Promise.resolve(failure("node-permission", "SANDBOX_TRUST_REQUIRED"));
  const args = ["--permission", "--max-old-space-size=64"];
  for (const readPath of input.allowedReadPaths ?? []) args.push(`--allow-fs-read=${readPath}`);
  args.push("-");
  return runCommandWithTimeout(process.execPath, args, bound(input.timeoutMs, 50, 5000, 1500), bound(input.maxOutputBytes, 256, 65536, 16384), "node-permission", {}, input.code);
}

/** Disposable, pre-provisioned Linux sandbox. The host operator must approve
 * and preload the exact OCI digest. No client-selected image or automatic pull.
 * The in-container deadline survives loss of the attaching CLI; explicit removal
 * handles ordinary timeout/cancellation. Host loss still requires operator GC.
 */
export async function runInLinuxContainerSandbox(input: {
  readonly code: string;
  readonly image?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}): Promise<ProcessSandboxResult> {
  const mode = "linux-container";
  const image = process.env.VIBRESS_SANDBOX_IMAGE;
  if (!image || !/^(?:docker\.io\/library\/)?node:24-bookworm-slim@sha256:[a-f0-9]{64}$/.test(image) || (input.image !== undefined && input.image !== image)) {
    return failure(mode, "SANDBOX_APPROVED_DIGEST_REQUIRED");
  }
  if (input.signal?.aborted) return failure(mode, "SANDBOX_CANCELLED");
  if (Buffer.byteLength(input.code, "utf8") > 1_048_576) return failure(mode, "SANDBOX_CODE_TOO_LARGE");
  const timeoutMs = bound(input.timeoutMs, 200, 15000, 8000);
  const maxOutputBytes = bound(input.maxOutputBytes, 256, 65536, 16384);
  const name = `vibress-sandbox-${randomUUID()}`;
  const args = [
    "run", "--rm", "--interactive", "--name", name, "--label", "org.vibress.sandbox=disposable",
    "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pids-limit=16", "--memory=128m", "--memory-swap=128m", "--cpus=0.5", "--user=65534:65534",
    "--log-driver=none", "--entrypoint=/usr/bin/timeout", image,
    "--signal=KILL", `${timeoutMs / 1000}s`, "node", "--permission", "--max-old-space-size=64", "-",
  ];
  const result = await runCommandWithTimeout("docker", args, timeoutMs + 2000, maxOutputBytes, mode, process.env, input.code, input.signal);
  // A CLI SIGKILL is not a container kill. Explicitly remove the named container.
  // An in-container deadline remains necessary if the parent process disappears.
  const cleanup = await runCommandWithTimeout("docker", ["container", "rm", "--force", name], 5000, 2048, mode, process.env);
  if (!cleanup.ok && !/No such container/i.test(cleanup.stderr)) {
    return failure(mode, "SANDBOX_CLEANUP_UNVERIFIED");
  }
  return result;
}

/** Operator/startup orphan recovery for disposable sandbox containers left behind by host/parent crashes. */
export async function cleanupOrphanedSandboxContainers(maxAgeSeconds = 60): Promise<{ readonly ok: boolean; readonly removed: readonly string[] }> {
  const listed = await runCommandWithTimeout(
    "docker",
    ["ps", "-a", "--filter", "label=org.vibress.sandbox=disposable", "--format", "{{.Names}}\t{{.State}}\t{{.CreatedAt}}"],
    5000, 65536, "linux-container", process.env,
  );
  if (!listed.ok) return { ok: false, removed: [] };
  const removed: string[] = [];
  const cutoffMs = Date.now() - Math.max(0, maxAgeSeconds) * 1000;
  for (const line of listed.stdout.split("\n").filter(Boolean)) {
    const [containerName, state, createdAt] = line.split("\t");
    if (!containerName || !/^vibress-sandbox-[0-9a-f-]+$/i.test(containerName)) continue;
    const createdMs = createdAt ? Date.parse(createdAt.replace(/ \+[0-9]{4} [A-Z]+$/, "")) : 0;
    if (state === "exited" || state === "dead" || state === "created" || (Number.isFinite(createdMs) && createdMs <= cutoffMs)) {
      const rm = await runCommandWithTimeout("docker", ["container", "rm", "--force", containerName], 5000, 2048, "linux-container", process.env);
      if (rm.ok || /No such container/i.test(rm.stderr)) removed.push(containerName);
    }
  }
  return { ok: true, removed };
}
