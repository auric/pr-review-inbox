// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The app starts the real git of Git for Windows, not its launcher (src/server/review/git.ts skipLauncher).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { gitEnv, launcherDirs, userGitEnv } from "../../src/server/review/git";

const win = process.platform === "win32";
const dirs: string[] = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
const KEYS = ["PATH", "MSYSTEM", "HOME"] as const;
const saved = KEYS.map((k) => [k, process.env[k]] as const);
const setEnv = (k: string, v: string | undefined) => {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  for (const [k, v] of saved) setEnv(k, v);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function layout(...files: string[]) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-git-env-")));
  dirs.push(root);
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  return root;
}

// The value of the PATH variable, whatever its case.
const pathOf = (env: Record<string, string>) => Object.entries(env).find(([k]) => /^PATH$/i.test(k))?.[1];

describe.skipIf(!win)("launcherDirs", () => {
  test("a launcher in cmd or bin gives the folder of the real git and usr\\bin", () => {
    for (const [launcher, system] of [
      ["cmd", "ucrt64"],
      ["bin", "ucrt64"],
      ["cmd", "mingw64"],
      ["cmd", "clangarm64"],
    ] as const) {
      const root = layout(`${launcher}/git.exe`, `${system}/bin/git.exe`);
      expect(launcherDirs(join(root, launcher))).toEqual([join(root, system, "bin"), join(root, "usr", "bin")]);
    }
  });

  test("a mingw64 launcher beside the real git in ucrt64 does not win", () => {
    const root = layout("cmd/git.exe", "ucrt64/bin/git.exe", "mingw64/bin/git.exe");
    expect(launcherDirs(join(root, "cmd"))?.[0]).toBe(join(root, "ucrt64", "bin"));
  });

  test("an unknown layout, a shim, the real git, and no git give null", () => {
    const shim = layout("shims/git.exe", "ucrt64/bin/git.exe");
    expect(launcherDirs(join(shim, "shims"))).toBeNull();
    expect(launcherDirs(join(layout("cmd/git.exe"), "cmd"))).toBeNull();
    expect(launcherDirs(join(layout("cmd/git.exe", "ucrt64/bin/git.exe"), "ucrt64", "bin"))).toBeNull();
    expect(launcherDirs(layout())).toBeNull();
  });

  test("a relative entry of PATH, which a repository can control, never names the git", () => {
    const planted = layout("cmd/git.exe", "ucrt64/bin/git.exe");
    const real = layout("cmd/git.exe", "ucrt64/bin/git.exe");
    const rel = relative(process.cwd(), join(planted, "cmd"));
    // The temp folder can be on another drive, and then no relative path reaches it.
    if (rel !== join(planted, "cmd")) expect(launcherDirs(rel)).toBeNull();
    expect(launcherDirs([".", rel, join(real, "cmd")].filter((p) => p !== join(planted, "cmd")).join(delimiter))?.[0]).toBe(
      join(real, "ucrt64", "bin"),
    );
  });
});

describe("the environment of git", () => {
  test.skipIf(!win)("an unknown layout changes no variable", () => {
    const root = layout("shims/git.exe");
    setEnv("PATH", join(root, "shims"));
    setEnv("MSYSTEM", undefined);
    expect(pathOf(userGitEnv())).toBe(join(root, "shims"));
    expect(userGitEnv().MSYSTEM).toBeUndefined();
  });

  test("another system changes no variable", () => {
    const root = layout("cmd/git.exe", "ucrt64/bin/git.exe");
    setEnv("PATH", join(root, "cmd"));
    setEnv("MSYSTEM", undefined);
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    expect(pathOf(gitEnv(join(root, "empty")))).toBe(join(root, "cmd"));
    expect(gitEnv(join(root, "empty")).MSYSTEM).toBeUndefined();
  });

  // Git for Windows only. The real git is at <root>\<system>\bin, and a launcher at <root>\cmd.
  const found = win ? Bun.which("git") : null;
  const cmd = found
    ? [join(dirname(found), "..", "cmd"), join(dirname(found), "..", "..", "cmd")].find((d) => existsSync(join(d, "git.exe")))
    : undefined;
  test.skipIf(!cmd || !launcherDirs(cmd))(
    "a program that git starts gets the same PATH, MSYSTEM, HOME, and ssh as from the launcher, and the process env stays as it was",
    () => {
      const home = layout("bin/ssh.exe");
      const system = join(process.env.SystemRoot as string, "System32");
      // ssh, sh, and the credential manager come from PATH.
      const show = 'alias.rl-env=!printf "%s\\n" "$PATH" "$MSYSTEM" "$HOME" "$PLINK_PROTOCOL"; type -p ssh sh git-credential-manager';
      const run = (argv0: string, env: Record<string, string>) => {
        const p = Bun.spawnSync([argv0, "-c", show, "rl-env"], { cwd: home, env, stdout: "pipe", stderr: "pipe" });
        return p.stdout.toString().trim().split("\n");
      };
      for (const [msystem, homeDir] of [
        [undefined, undefined],
        [undefined, home],
        ["MINGW64", home],
      ]) {
        const path = [join(system, "OpenSSH"), system, cmd as string].join(delimiter);
        setEnv("PATH", path);
        setEnv("MSYSTEM", msystem);
        setEnv("HOME", homeDir);
        const plain = Object.fromEntries(
          Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^GIT_/i.test(e[0])),
        );
        const before = run(join(cmd as string, "git.exe"), plain);
        expect(before.length).toBeGreaterThan(4);
        expect(before.some((l) => /\/usr\/bin\/ssh/.test(l))).toBe(true);
        const env = userGitEnv();
        expect(Bun.which("git", { PATH: pathOf(env) })).toBe(join(launcherDirs(cmd as string)?.[0] as string, "git.exe"));
        expect(run("git", env)).toEqual(before);
        expect([process.env.PATH, process.env.MSYSTEM, process.env.HOME]).toEqual([path, msystem, homeDir]);
      }
    },
    30_000,
  );
});
