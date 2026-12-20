import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Compile the same pure Swift code that drives the app, without needing a Simulator.
test("iPhone push menu tracks and settles the native motion contract", { skip: process.platform !== "darwin" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wolfpack-push-menu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const motion = fileURLToPath(new URL("../ios/WolfpackApp/Sources/PushMenuMotion.swift", import.meta.url));
  const fixture = fileURLToPath(new URL("./fixtures/ios-push-menu.swift", import.meta.url));
  const binary = join(dir, "motion-tests");
  const compile = spawnSync("xcrun", ["swiftc", motion, fixture, "-o", binary], { encoding: "utf8" });
  assert.equal(compile.status, 0, compile.error?.message ?? compile.stderr);
  const run = spawnSync(binary, { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /6 push-menu checks passed/);
});
