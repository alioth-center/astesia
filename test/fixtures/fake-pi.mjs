#!/usr/bin/env node
import { readdirSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_PI_SCENARIO;
if (scenario === "boot") {
  writeSync(2, "PI-BOOT-ERR\n");
  process.exit(2);
}

const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const emit = (events) => events.forEach(send);
function emitWithEof(events) {
  process.stdin.once("end", () => send({ type: "eof" }));
  emit(events);
}
const writeSteps = () => writeSync(1, [1, 2, 3].map((n) => `${JSON.stringify({ type: "step", n })}\n`).join(""));
const hang = () => setInterval(send, 100, { type: "tick" });
const started = { type: "response", command: "prompt", success: true, data: { disposition: "started" } };
const settled = { type: "agent_settled", aborted: false };
const assistant = (stopReason) => ({ type: "message_end", message: { role: "assistant", stopReason } });
const toolEvents = [{ type: "tool_execution_start" }, { type: "tool_execution_end" }];

if (process.env.FAKE_PI_RECORD) {
  const dir = process.env.PI_CODING_AGENT_DIR;
  const readJson = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  writeFileSync(process.env.FAKE_PI_RECORD, JSON.stringify({
    argv: process.argv.slice(2), cwd: process.cwd(), env: process.env,
    files: readdirSync(dir, { recursive: true }).sort(), mode: statSync(dirname(dir)).mode & 0o777,
    models: readJson("models.json"), settings: readJson("settings.json"),
  }));
}

const scenarios = {
  ok: () => emit([started, assistant("stop"), settled]),
  "retry-fail": () => emit([{ type: "auto_retry_end", success: false }, assistant("error"), settled]),
  aborted: () => emit([...toolEvents, { type: "agent_settled", aborted: true }]),
  "assistant-error": () => emit([assistant("error"), settled]),
  "assistant-aborted": () => emit([assistant("aborted"), settled]),
  rejected: () => emitWithEof([{ type: "response", command: "prompt", success: false }]),
  handled: () => emitWithEof([{ ...started, data: { disposition: "handled" } }]),
  echo: (line) => emitWithEof([{ type: "echo", line }, started, settled]),
  frames() {
    const first = Buffer.from(`${JSON.stringify({ type: "frame", text: "中文" })}\n`);
    const mid = first.indexOf(0xe4) + 1;
    process.stderr.write("PI-STDERR-MARK\n");
    process.stdout.write(first.subarray(0, mid));
    setTimeout(() => {
      process.stdout.write(first.subarray(mid));
      process.stdout.write(`${JSON.stringify({ type: "frame", text: "crlf" })}\r\n\n`);
      emit([{ type: "frame", text: "a\u2028b\u2029c" }, settled]);
    }, 10);
  },
  "retry-ok"() {
    emitWithEof([...toolEvents, assistant("error"), { type: "agent_end", willRetry: true }]);
    setTimeout(() => {
      emit([{ type: "auto_retry_start" }, assistant("stop"), { type: "auto_retry_end", success: true }]);
      send({ type: "agent_end", willRetry: false });
      setTimeout(() => send(settled), 10);
    }, 10);
  },
  crash() {
    writeSteps();
    writeSync(1, '{"type":"residual","partial":');
    process.exit(9);
  },
  killed() {
    writeSteps();
    process.kill(process.pid, "SIGKILL");
  },
  stubborn() {
    process.on("SIGTERM", () => send({ type: "signal", signal: "SIGTERM" }));
    send(settled);
    setInterval(() => {}, 1000);
  },
  hang,
  "hang-ignore"() {
    process.on("SIGTERM", () => {});
    hang();
  },
  "exit-3"() {
    emit([assistant("stop"), settled]);
    const padding = " PI-STDERR-TAIL\n".padStart(8192 - "apikey-0001".length, "x");
    process.stderr.write("PI-STDERR-HEAD\nsk-test-");
    process.stderr.write(`apikey-0001${padding}`);
    process.exitCode = 3;
  },
};

createInterface({ input: process.stdin }).once("line", scenarios[scenario]);
