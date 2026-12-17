import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const main = new URL("../../src/CoachCLI/main.ts", import.meta.url).pathname;

test("coach track follows a Chinese script, which needs the Han reading table loaded first", () => {
  const dir = mkdtempSync(join(tmpdir(), "coach-track-"));
  try {
    writeFileSync(join(dir, "script.txt"), "大家好。\n");
    const words = ["大", "家", "好"].map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.3 }));
    writeFileSync(join(dir, "events.json"), JSON.stringify([{ kind: "final", at: 1.2, words }, { kind: "ended", at: 1.4 }]));
    const output = execFileSync(process.execPath, [main, "track", join(dir, "script.txt"), join(dir, "events.json"), "--lang", "zh"], { encoding: "utf8" });
    expect(output).toMatch(/words: 2 +correct 2 .*wrong 0/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
