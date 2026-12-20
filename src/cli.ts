import { closeSync, fsyncSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createIsolation, readModelConfig, type ModelConfig } from "./isolation.ts";
import { failureReason, runPi, type PiRunResult } from "./pi-rpc.ts";

const USAGE = "usage: node src/cli.ts --workspace <dir> --prompt <file> --trace <file> --model-config <file> [--pi <path>]";

type CliInputs = {
  workspace: string;
  promptText: string;
  modelConfigPath: string;
  tracePath: string;
  piPath: string;
};

function parseInputs(args: string[]): CliInputs {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      workspace: { type: "string" },
      prompt: { type: "string" },
      trace: { type: "string" },
      "model-config": { type: "string" },
      pi: { type: "string" },
    },
  });
  const { workspace: workspaceArg, prompt, trace, "model-config": modelConfigPath, pi } = values;
  if (!workspaceArg) throw new Error("missing required option --workspace");
  if (!prompt) throw new Error("missing required option --prompt");
  if (!trace) throw new Error("missing required option --trace");
  if (!modelConfigPath) throw new Error("missing required option --model-config");
  if (pi === "") throw new Error("missing value for --pi");
  const workspace = resolve(workspaceArg);
  if (!statSync(workspace).isDirectory()) throw new Error(`workspace is not a directory: ${workspace}`);
  const promptText = readFileSync(prompt, "utf8");
  if (!promptText.trim()) throw new Error(`prompt file is empty: ${prompt}`);
  return { workspace, promptText, modelConfigPath, tracePath: resolve(trace), piPath: pi ? resolve(pi) : "pi" };
}

function writeDiagnostic(message: string, apiKey?: string): void {
  const redacted = apiKey ? message.replaceAll(apiKey, "***") : message;
  const lines = redacted.replace(/\r?\n$/, "").split(/\r?\n/);
  process.stderr.write(lines.map((line) => `pi-driver: ${line}\n`).join(""));
}

async function runIsolated({ piPath, workspace, promptText }: CliInputs, config: ModelConfig, traceFd: number) {
  const { apiKey } = config;
  const controller = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => {
    controller.abort(signal);
    writeDiagnostic(`received ${signal}, stopping pi`, apiKey);
  };
  const { root, env } = createIsolation(config);
  try {
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    return await runPi({ piPath, workspace, env, apiKey, promptText, traceFd, signal: controller.signal });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    rmSync(root, { recursive: true, force: true });
  }
}

async function main(): Promise<0 | 1 | 2> {
  let inputs: CliInputs;
  let config: ModelConfig;
  let traceFd: number;
  try {
    inputs = parseInputs(process.argv.slice(2));
    config = readModelConfig(inputs.modelConfigPath);
    traceFd = openSync(inputs.tracePath, "w");
  } catch (error) {
    writeDiagnostic(error instanceof Error ? error.message : String(error));
    writeDiagnostic(USAGE);
    return 2;
  }

  const { apiKey } = config;
  let result: PiRunResult;
  try {
    try {
      result = await runIsolated(inputs, config, traceFd);
      fsyncSync(traceFd);
    } finally {
      closeSync(traceFd);
    }
  } catch (error) {
    writeDiagnostic(error instanceof Error ? error.message : String(error), apiKey);
    return 1;
  }

  const reason = failureReason(result);
  const ok = reason === null;
  const { settled, aborted, exitCode, signal, durationMs, detail, stderrTail } = result;
  process.stdout.write(JSON.stringify({
    ok, reason, settled, aborted, piExitCode: exitCode, piSignal: signal, durationMs, tracePath: inputs.tracePath,
  }) + "\n");
  if (!ok) {
    writeDiagnostic(`run failed: ${reason}${detail ? ": " + detail : ""}`, apiKey);
    if (stderrTail) writeDiagnostic(`pi stderr (tail):\n${stderrTail}`, apiKey);
  }
  return ok ? 0 : 1;
}

process.exitCode = await main();
