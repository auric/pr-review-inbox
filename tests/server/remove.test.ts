// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removePath, removePathSync } from "../../src/server/remove";

console.log(`remove helper: ${Bun.resolveSync("../../src/server/remove", import.meta.dir)}`);

const fail = (code: string) => Object.assign(new Error(code), { code });

// A remove function that throws code for the first n calls.
function flaky(n: number, code = "EBUSY") {
  const calls: { path: string; recursive: boolean }[] = [];
  const fn = (path: string, o: { recursive: boolean }) => {
    calls.push({ path, recursive: o.recursive });
    if (calls.length <= n) throw fail(code);
  };
  return { calls, fn };
}

describe("removePathSync", () => {
  test("retries a busy path and then removes it", () => {
    const r = flaky(2);
    const waits: number[] = [];
    removePathSync("x", { retries: 3, delayMs: 7 }, r.fn, (ms) => waits.push(ms));
    expect(r.calls).toHaveLength(3);
    expect(waits).toEqual([7, 7]);
  });

  test("gives up after the retries and throws the last error", () => {
    const r = flaky(Number.POSITIVE_INFINITY, "EPERM");
    const t = performance.now();
    expect(() => removePathSync("x", { retries: 3, delayMs: 20 }, r.fn)).toThrow("EPERM");
    expect(r.calls).toHaveLength(4);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  test("throws another error at once", () => {
    const r = flaky(1, "EINVAL");
    const waits: number[] = [];
    expect(() => removePathSync("x", {}, r.fn, (ms) => waits.push(ms))).toThrow("EINVAL");
    expect(r.calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  test("keeps the recursive flag of the caller", () => {
    const r = flaky(0);
    removePathSync("a", {}, r.fn);
    removePathSync("b", { recursive: false }, r.fn);
    expect(r.calls).toEqual([
      { path: "a", recursive: true },
      { path: "b", recursive: false },
    ]);
  });
});

describe("removePath", () => {
  test("retries a busy path and then removes it", async () => {
    const r = flaky(2, "ENOTEMPTY");
    const waits: number[] = [];
    const fn = async (p: string, o: { recursive: boolean }) => r.fn(p, o);
    await removePath("x", { retries: 10 }, fn, async (ms) => waits.push(ms));
    expect(r.calls).toHaveLength(3);
    expect(waits).toEqual([100, 100]);
  });

  test("gives up after the retries and throws the last error", async () => {
    const r = flaky(Number.POSITIVE_INFINITY, "EACCES");
    const fn = async (p: string, o: { recursive: boolean }) => r.fn(p, o);
    const t = performance.now();
    await expect(removePath("x", { retries: 3, delayMs: 20 }, fn)).rejects.toThrow("EACCES");
    expect(r.calls).toHaveLength(4);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

// Windows refuses to delete the cwd of a live process. Bun's rm and rmSync do not retry this (EBUSY at once).
describe.skipIf(process.platform !== "win32")("a folder that a child process holds", () => {
  async function held() {
    const dir = mkdtempSync(join(tmpdir(), "rl-remove-"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "f.txt"), "x");
    const child = Bun.spawn([process.execPath, "-e", "console.log('ready'); setTimeout(() => {}, 200)"], { cwd: dir, stdout: "pipe" });
    const reader = child.stdout.getReader();
    await Promise.race([reader.read(), Bun.sleep(10_000)]);
    let code = "";
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      code = (e as NodeJS.ErrnoException).code ?? "";
    }
    expect(code).toBe("EBUSY");
    return { dir, child };
  }

  test("removePath waits until the child exits", async () => {
    const { dir, child } = await held();
    try {
      await removePath(dir, { retries: 10 });
      expect(existsSync(dir)).toBe(false);
    } finally {
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("removePathSync waits until the child exits", async () => {
    const { dir, child } = await held();
    try {
      removePathSync(dir, { retries: 10 });
      expect(existsSync(dir)).toBe(false);
    } finally {
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
