import assert from "node:assert/strict";
import { test } from "node:test";
import type { FailureReason, PiRunResult } from "../src/pi-rpc.ts";
import { failureReason, splitLines } from "../src/pi-rpc.ts";

test("splitLines boundaries", () => {
  const lines: string[] = [];
  const push = splitLines((line) => lines.push(line));
  const utf8 = Buffer.from("  中文🙂  \r", "utf8");
  const emojiSplit = utf8.indexOf(0xf0) + 2;
  push(utf8.subarray(0, 4));
  push(utf8.subarray(4, emojiSplit));
  push(utf8.subarray(emojiSplit));
  push(Buffer.from("\n\n\n\r\n  plain  \r\nfirst\nsecond\n", "utf8"));
  push(Buffer.from('{"text":"a\u2028b\u2029c"}\n{"partial":', "utf8"));
  assert.deepEqual(lines, ["  中文🙂  ", "  plain  ", "first", "second", '{"text":"a\u2028b\u2029c"}']);
});

test("failureReason priority", () => {
  const ok: PiRunResult = {
    spawnError: null, promptNotStarted: false, detail: null, settled: true,
    aborted: false, retryFailed: false, lastStopReason: "stop", forced: false,
    interrupted: false, exitCode: 0, signal: null, durationMs: 10, stderrTail: "",
  };
  const cases: ReadonlyArray<[string, Partial<PiRunResult>, FailureReason | null]> = [
    ["ok baseline", {}, null],
    ["retry recovered", { retryFailed: false, lastStopReason: "stop", stderrTail: "retried" }, null],
    ["interrupted beats spawn_failed", { interrupted: true, spawnError: "ENOENT" }, "interrupted"],
    ["spawn_failed beats prompt_not_started", { spawnError: "ENOENT", promptNotStarted: true, exitCode: null }, "spawn_failed"],
    ["prompt_not_started beats not_settled", { promptNotStarted: true, settled: false }, "prompt_not_started"],
    ["not_settled beats settled_aborted", { settled: false, aborted: true }, "not_settled"],
    ["settled_aborted beats retry_failed", { aborted: true, retryFailed: true }, "settled_aborted"],
    ["retry_failed beats assistant_error", { retryFailed: true, lastStopReason: "error" }, "retry_failed"],
    ["assistant_error on error beats shutdown_timeout", { lastStopReason: "error", forced: true }, "assistant_error"],
    ["assistant_error on aborted", { lastStopReason: "aborted" }, "assistant_error"],
    ["shutdown_timeout beats signal exit", { forced: true, exitCode: null, signal: "SIGTERM" }, "shutdown_timeout"],
    ["pi_exit_abnormal nonzero", { exitCode: 2 }, "pi_exit_abnormal"],
    ["pi_exit_abnormal signal", { exitCode: null, signal: "SIGTERM" }, "pi_exit_abnormal"],
  ];
  for (const [name, patch, expected] of cases) {
    assert.equal(failureReason({ ...ok, ...patch }), expected, name);
  }
});
