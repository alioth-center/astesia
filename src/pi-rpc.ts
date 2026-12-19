export type FailureReason =
  | "interrupted"
  | "spawn_failed"
  | "prompt_not_started"
  | "not_settled"
  | "settled_aborted"
  | "retry_failed"
  | "assistant_error"
  | "shutdown_timeout"
  | "pi_exit_abnormal";

export type PiRunResult = {
  spawnError: string | null;
  promptNotStarted: boolean;
  detail: string | null;
  settled: boolean;
  aborted: boolean | null;
  retryFailed: boolean;
  lastStopReason: string | null;
  forced: boolean;
  interrupted: boolean;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stderrTail: string;
};

export type RunPiOptions = {
  piPath: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  promptText: string;
  traceFd: number;
  signal: AbortSignal;
};

const PI_ARGS = ["--mode", "rpc", "--no-approve", "--no-extensions", "--no-session"] as const;
const EOF_GRACE_MS = 5000;
const KILL_GRACE_MS = 3000;
const STDERR_TAIL_CHARS = 8192;

export function splitLines(onLine: (line: string) => void): (chunk: Buffer) => void {
  // TODO(skeleton): splitLines
  throw new Error("TODO(skeleton): splitLines");
}

export function failureReason(result: PiRunResult): FailureReason | null {
  // TODO(skeleton): failureReason
  throw new Error("TODO(skeleton): failureReason");
}

export async function runPi(options: RunPiOptions): Promise<PiRunResult> {
  // TODO(skeleton): runPi
  throw new Error("TODO(skeleton): runPi");
}
