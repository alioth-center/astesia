#!/usr/bin/env node
import { readdirSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const scenario = process.env.FAKE_PI_SCENARIO;
const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const emit = (events) => events.forEach(send);
const started = { type: "response", command: "prompt", success: true, data: { disposition: "started" } };
const settled = { type: "agent_settled", aborted: false };
const assistant = (stopReason) => ({ type: "message_end", message: { role: "assistant", stopReason } });
const toolEvents = [{ type: "tool_execution_start" }, { type: "tool_execution_end" }];
const sendEof = () => send({ type: "eof" });
let onEof = () => {};

if (process.env.FAKE_PI_RECORD) {
  const dir = process.env.PI_CODING_AGENT_DIR;
  const readJson = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  writeFileSync(process.env.FAKE_PI_RECORD, JSON.stringify({
    argv: process.argv.slice(2), cwd: process.cwd(), env: process.env,
    files: readdirSync(dir, { recursive: true }).sort(), mode: statSync(dirname(dir)).mode & 0o777,
    models: readJson("models.json"), settings: readJson("settings.json"),
  }));
}

const scriptedEvents = {
  ok: [started, assistant("stop"), settled],
  "exit-3": [assistant("stop"), settled],
  "retry-fail": [{ type: "auto_retry_end", success: false }, assistant("error"), settled],
  aborted: [...toolEvents, { type: "agent_settled", aborted: true }],
  "assistant-error": [assistant("error"), settled],
  "assistant-aborted": [assistant("aborted"), settled],
  rejected: [{ type: "response", command: "prompt", success: false, error: "rejected" }],
  handled: [{ type: "response", command: "prompt", success: true, data: { disposition: "handled" } }],
};

function play(line) {
  if (scenario === "echo") {
    emit([{ type: "echo", line }, started, settled]);
    onEof = sendEof;
  } else if (scenario === "frames") {
    const first = Buffer.from(`${JSON.stringify({ type: "frame", text: "中文" })}\n`);
    const mid = first.indexOf(0xe4) + 1;
    process.stderr.write("PI-STDERR-MARK\n");
    process.stdout.write(first.subarray(0, mid));
    setTimeout(() => {
      process.stdout.write(first.subarray(mid));
      process.stdout.write(`${JSON.stringify({ type: "frame", text: "crlf" })}\r\n\n`);
      emit([{ type: "frame", text: "a\u2028b\u2029c" }, settled]);
    }, 10);
  } else if (scenario === "retry-ok") {
    onEof = sendEof;
    emit([...toolEvents, assistant("error"), { type: "agent_end", willRetry: true }]);
    setTimeout(() => {
      emit([{ type: "auto_retry_start" }, assistant("stop"), { type: "auto_retry_end", success: true }]);
      send({ type: "agent_end", willRetry: false });
      setTimeout(() => send(settled), 10);
    }, 10);
  } else if (scenario === "crash" || scenario === "killed") {
    writeSync(1, [1, 2, 3].map((n) => `${JSON.stringify({ type: "step", n })}\n`).join(""));
    if (scenario === "killed") return process.kill(process.pid, "SIGKILL");
    writeSync(1, '{"type":"residual","partial":');
    process.exit(9);
  } else if (scenario === "stubborn") {
    process.on("SIGTERM", () => send({ type: "signal", signal: "SIGTERM" }));
    send(settled);
    setInterval(() => {}, 1000);
  } else if (scenario === "hang" || scenario === "hang-ignore") {
    if (scenario === "hang-ignore") process.on("SIGTERM", () => {});
    send({ type: "tick" });
    setInterval(() => send({ type: "tick" }), 100);
  } else if (Object.hasOwn(scriptedEvents, scenario)) {
    emit(scriptedEvents[scenario]);
    if (scenario === "exit-3") {
      process.stderr.write(`PI-STDERR-HEAD${"x".repeat(8200)}sk-test-apikey-0001 PI-STDERR-TAIL\n`);
      onEof = () => { process.exitCode = 3; };
    } else if (scenario === "rejected" || scenario === "handled") onEof = sendEof;
  }
}

if (scenario === "boot") {
  writeSync(2, "PI-BOOT-ERR\n");
  process.exit(2);
}

let buf = "", handled = false;
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  if (handled) return;
  const nl = (buf += chunk).indexOf("\n");
  if (nl === -1) return;
  handled = true;
  play(buf.slice(0, nl));
}).on("end", () => onEof());
