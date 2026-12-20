import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    workspace: { type: "string" },
    prompt: { type: "string" },
    trace: { type: "string" },
    "model-config": { type: "string" },
    pi: { type: "string" },
  },
});
if (!args.workspace || !args.prompt || !args.trace || !args["model-config"] || !args.pi) {
  throw new Error("Expected --workspace, --prompt, --trace, --model-config and --pi");
}

if (!statSync(args.workspace).isDirectory()) throw new Error("Workspace is not a directory");
if (!readFileSync(args.prompt, "utf8").trim()) throw new Error("Prompt is empty");
JSON.parse(readFileSync(args["model-config"], "utf8"));

const probe = spawnSync(
  args.pi,
  ["--mode", "rpc", "--no-approve", "--no-extensions", "--no-session"],
  { cwd: args.workspace, input: '{"id":"probe-1","type":"get_state"}\n', encoding: "utf8" },
);
if (probe.error) throw probe.error;
if (probe.status !== 0 || probe.signal) {
  throw new Error(`Pi RPC probe failed (status=${probe.status}, signal=${probe.signal})`);
}

let response: unknown;
for (const line of probe.stdout.split("\n")) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    continue;
  }
  if (entry?.id === "probe-1" && entry.command === "get_state" && entry.success === true) {
    response = entry;
    break;
  }
}
if (!response) throw new Error("Missing successful probe-1 get_state response");

const pid1 = readFileSync("/proc/1/comm", "utf8").trim();
writeFileSync(args.trace, JSON.stringify({ pid1, args, response }) + "\n");
