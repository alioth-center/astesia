import assert from "node:assert/strict";
import { test } from "node:test";
import { splitLines } from "../src/pi-rpc.ts";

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
