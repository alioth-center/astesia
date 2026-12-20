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

// TODO(skeleton): Check the workspace directory, read a nonempty prompt and parse the model config.
// TODO(skeleton): Run the Pi RPC probe in the workspace and find the successful probe-1 get_state response.
// TODO(skeleton): Write pid1 from /proc/1/comm, args and response as one JSON line to the trace.
throw new Error("RPC probe is not implemented");
