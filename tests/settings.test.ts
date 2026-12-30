// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { dbPath, PROFILES_VERSION, readConfig, writeConfig } from "../src/server/config";
import { createLive } from "../src/server/live";
import { log } from "../src/server/log";
import {
  EXPLAIN_V2,
  type Profile,
  profileRevision,
  RETIRED_PROFILES,
  SHIPPED_PROFILES,
  shippedHash,
  testPass,
} from "../src/server/review/catalog";
import { createSecrets, type SecretBackend } from "../src/server/secrets";
import { createSettings, type Settings } from "../src/server/settings";
import { profileInput, type SettingsDto, type TaskPreviewDto } from "../src/shared/dto";
import { FAKE_TOKEN, type FakeBitbucket, fixture, key, startFakeBitbucket, TEST_CA_FILE } from "./support/fake-bitbucket";
import { type FakeJira, JIRA_EMAIL, JIRA_TOKEN, startFakeJira } from "./support/fake-jira";
import { DASHBOARD_PATH } from "./support/scenarios";

const DEFAULT_RULES = (["branch", "title", "description"] as const).map((source) => ({
  source,
  pattern: String.raw`[A-Z][A-Z0-9]+-\d+`,
  timedOut: false,
}));

process.env.REVIEW_LOOP_SECRETS = "memory";
const root = mkdtempSync(join(tmpdir(), "rl-settings-"));
process.env.REVIEW_LOOP_DATA_DIR = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PORT = 7317;
const SESSION = "s".repeat(64);
const ORIGIN = `http://127.0.0.1:${PORT}`;

let fake: FakeBitbucket;
let dir: string;
let n = 0;
beforeEach(() => {
  fake = startFakeBitbucket({ routes: { [key("GET", DASHBOARD_PATH)]: fixture("dashboard-pull-requests-page.json") } });
  dir = join(root, `case-${n++}`);
});
const opened: Settings[] = [];
afterEach(() => {
  fake.stop();
  for (const s of opened.splice(0)) s.close();
});

function setup(backend?: SecretBackend) {
  const settings = createSettings({ dir, secrets: backend ? createSecrets(backend) : undefined });
  opened.push(settings);
  const app = createApp({ port: PORT, token: SESSION, live: createLive(), settings });
  const call = (method: string, body?: unknown) =>
    app.request(`${ORIGIN}/api/settings`, {
      method,
      headers: { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    settings,
    get: async () => (await (await call("GET")).json()) as SettingsDto,
    put: (body: unknown) => call("PUT", body),
  };
}

const UNEDITED = { general: { fields: [], newer: [] }, explain: { fields: [], newer: [] } };

describe("settings API", () => {
  test("GET without config gives the not-configured shape", async () => {
    const s = setup();
    expect(await s.get()).toEqual({
      baseUrl: null,
      user: null,
      tokenStored: false,
      tokenStorage: "memory",
      caFile: null,
      notifications: false,
      markAi: true,
      markSeverity: true,
      taskRules: DEFAULT_RULES,
      taskLink: null,
      checkSeconds: 60,
      profiles: SHIPPED_PROFILES,
      shippedProfiles: SHIPPED_PROFILES,
      profileEdits: UNEDITED,
      jira: { baseUrl: null, caFile: null, email: null, tokenStored: false },
      jenkins: { baseUrl: null, user: null, caFile: null, tokenStored: false },
      sessions: false,
      usageResume: false,
      askAttachments: true,
      autoAttachments: false,
      taskPlanCheck: true,
      taskPrTexts: false,
      taskBranchPrefixes: ["feature/", "bugfix/", "hotfix/"],
      runLimits: {
        reviewMinutes: 60,
        interviewRounds: 2,
        testFixTries: 3,
        planTurns: 80,
        runsAtOnce: 3,
        sessionContextCap: 100_000,
        sessionTurns: 500,
      },
    });
    expect(existsSync(dir)).toBe(false);
  });

  test("accountChanged: a new token of the same server and user is false; a new user or base URL is true", async () => {
    const s = setup();
    const changed: boolean[] = [];
    s.settings.onSettingsChanged((st) => changed.push(st.accountChanged));
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    fake.token = "rotated-token";
    expect((await s.put({ baseUrl: fake.url, token: "rotated-token" })).status).toBe(200);
    fake.user = "other.user";
    expect((await s.put({ baseUrl: fake.url, token: "rotated-token" })).status).toBe(200);
    fake.routes[key("GET", `/context${DASHBOARD_PATH}`)] = fixture("dashboard-pull-requests-page.json");
    expect((await s.put({ baseUrl: `${fake.url}/context`, token: "rotated-token" })).status).toBe(200);
    expect(changed).toEqual([true, false, true, true]);
  });

  test("valid PUT against the fake server stores the settings", async () => {
    const s = setup();
    const changed: string[] = [];
    s.settings.onSettingsChanged((st) => changed.push(st.config.baseUrl));
    const res = await s.put({ baseUrl: `${fake.url}/`, token: FAKE_TOKEN, notifications: true });
    expect(res.status).toBe(200);
    const expected = {
      baseUrl: fake.url,
      user: "jdoe",
      tokenStored: true,
      tokenStorage: "memory" as const,
      caFile: null,
      notifications: true,
      markAi: true,
      markSeverity: true,
      taskRules: DEFAULT_RULES,
      taskLink: null,
      checkSeconds: 60,
      profiles: SHIPPED_PROFILES,
      shippedProfiles: SHIPPED_PROFILES,
      profileEdits: UNEDITED,
      jira: { baseUrl: null, caFile: null, email: null, tokenStored: false },
      jenkins: { baseUrl: null, user: null, caFile: null, tokenStored: false },
      sessions: false,
      usageResume: false,
      askAttachments: true,
      autoAttachments: false,
      taskPlanCheck: true,
      taskPrTexts: false,
      taskBranchPrefixes: ["feature/", "bugfix/", "hotfix/"],
      runLimits: {
        reviewMinutes: 60,
        interviewRounds: 2,
        testFixTries: 3,
        planTurns: 80,
        runsAtOnce: 3,
        sessionContextCap: 100_000,
        sessionTurns: 500,
      },
    };
    expect(await res.json()).toEqual(expected);
    expect(await s.get()).toEqual(expected);
    expect(changed).toEqual([fake.url]);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8"))).toEqual({
      baseUrl: fake.url,
      userSlug: "jdoe",
      notifications: true,
      profilesVersion: PROFILES_VERSION,
    });
    expect(s.settings.db()).not.toBeNull();
    expect(await (await s.settings.provider())?.currentUser()).toBe("jdoe");
  });

  test("same origin without token reuses the stored token", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const before = fake.requests.length;
    expect((await s.put({ baseUrl: fake.url, caFile: TEST_CA_FILE })).status).toBe(200);
    expect(fake.requests.length).toBe(before + 1);
    expect((await s.get()).caFile).toBe(TEST_CA_FILE);
  });

  test("overlapping PUTs run one at a time, so the config and the database stay a pair", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    fake.routes[key("GET", DASHBOARD_PATH)] = { ...fixture<object>("dashboard-pull-requests-page.json"), delayMs: 200 };
    const other = startFakeBitbucket({ routes: { [key("GET", DASHBOARD_PATH)]: fixture("dashboard-pull-requests-page.json") } });
    try {
      const toOther = s.put({ baseUrl: other.url, token: FAKE_TOKEN });
      const tokenOnly = s.put({ baseUrl: fake.url, token: FAKE_TOKEN });
      expect((await toOther).status).toBe(200);
      expect((await tokenOnly).status).toBe(200);
    } finally {
      other.stop();
    }
    expect(s.settings.config()?.baseUrl).toBe(fake.url);
    expect(s.settings.db()?.filename).toBe(dbPath(dir, fake.url));
  });

  test("notifications-only PUT saves without a Bitbucket request", async () => {
    const s = setup();
    const changed: boolean[] = [];
    s.settings.onSettingsChanged((st) => changed.push(st.config.notifications));
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const before = fake.requests.length;
    fake.stop();
    const res = await s.put({ baseUrl: `${fake.url}/`, notifications: true });
    expect(res.status).toBe(200);
    expect((await res.json()).notifications).toBe(true);
    expect(fake.requests.length).toBe(before);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).notifications).toBe(true);
    expect(changed).toEqual([false]);
  });

  test("markAi saves without a Bitbucket request and persists across a restart", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    expect((await s.get()).markAi).toBe(true);
    const before = fake.requests.length;
    const res = await s.put({ baseUrl: fake.url, markAi: false });
    expect(res.status).toBe(200);
    expect((await res.json()).markAi).toBe(false);
    expect(fake.requests.length).toBe(before);
    // A PUT without markAi keeps the stored value.
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).markAi).toBe(false);
    s.settings.close();
    const again = setup();
    expect(await again.get()).toMatchObject({ markAi: false, notifications: true });
    expect(again.settings.config()?.markAi).toBe(false);
  });

  test("AC-B24 (server): the branch prefix list saves in order, persists, and refuses a bad list with its sentence", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const list = ["task/", "feature/", "users/me/"];
    const res = await s.put({ baseUrl: fake.url, taskBranchPrefixes: list });
    expect(res.status).toBe(200);
    expect((await res.json()).taskBranchPrefixes).toEqual(list);
    // A PUT without the list keeps it.
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    for (const [bad, error] of [
      [[], "Keep at least one prefix."],
      [["a/", "a/"], "This prefix is already in the list."],
      [Array.from({ length: 51 }, (_, i) => `p${i}/`), "At most 50 prefixes."],
      [["bad.."], "Invalid branch prefix."],
      [[""], "Invalid branch prefix."],
      [[`${"x".repeat(40)}/`], "Invalid branch prefix."],
    ] as const) {
      const r = await s.put({ baseUrl: fake.url, taskBranchPrefixes: bad });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error });
    }
    s.settings.close();
    expect((await setup().get()).taskBranchPrefixes).toEqual(list);
  });

  test("limits decision 2: the branch prefix list takes 50 prefixes", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const list = Array.from({ length: 50 }, (_, i) => `p${i}/`);
    const res = await s.put({ baseUrl: fake.url, taskBranchPrefixes: list });
    expect(res.status).toBe(200);
    expect((await res.json()).taskBranchPrefixes).toEqual(list);
  });

  test("limits decision 3, AC-B187: the run limits save key by key, persist, refuse a value out of bounds, and default when unset", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const def = {
      reviewMinutes: 60,
      interviewRounds: 2,
      testFixTries: 3,
      planTurns: 80,
      runsAtOnce: 3,
      sessionContextCap: 100_000,
      sessionTurns: 500,
    };
    expect((await s.get()).runLimits).toEqual(def);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).runLimits).toBeUndefined();
    let res = await s.put({ baseUrl: fake.url, runLimits: { sessionTurns: 1000, planTurns: 500 } });
    expect(res.status).toBe(200);
    expect((await res.json()).runLimits).toEqual({ ...def, sessionTurns: 1000, planTurns: 500 });
    // config.json keeps a key only when it changed.
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).runLimits).toEqual({ sessionTurns: 1000, planTurns: 500 });
    // A second PUT keeps the other stored keys. A PUT without runLimits keeps all.
    res = await s.put({ baseUrl: fake.url, runLimits: { reviewMinutes: 10, interviewRounds: 5, testFixTries: 1, runsAtOnce: 10 } });
    const all = {
      reviewMinutes: 10,
      interviewRounds: 5,
      testFixTries: 1,
      planTurns: 500,
      runsAtOnce: 10,
      sessionContextCap: 100_000,
      sessionTurns: 1000,
    };
    expect((await res.json()).runLimits).toEqual(all);
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    const { sessionContextCap: _, ...stored } = all;
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).runLimits).toEqual(stored);
    for (const [bad, error] of [
      [{ sessionTurns: 49 }, "Type a whole number from 50 to 1000."],
      [{ sessionTurns: 1001 }, "Type a whole number from 50 to 1000."],
      [{ sessionTurns: 0 }, "Type a whole number from 50 to 1000."],
      [{ sessionContextCap: 19_999 }, "Type a whole number from 20000 to 500000."],
      [{ sessionContextCap: 500_001 }, "Type a whole number from 20000 to 500000."],
      [{ reviewMinutes: 0 }, "Type a whole number from 10 to 240."],
      [{ reviewMinutes: 241 }, "Type a whole number from 10 to 240."],
      [{ interviewRounds: 0 }, "Type a whole number from 1 to 5."],
      [{ interviewRounds: 6 }, "Type a whole number from 1 to 5."],
      [{ testFixTries: 11 }, "Type a whole number from 1 to 10."],
      [{ planTurns: 501 }, "Type a whole number from 20 to 500."],
      [{ planTurns: 80.5 }, "Type a whole number from 20 to 500."],
      [{ runsAtOnce: 0 }, "Type a whole number from 1 to 10."],
      [{ runsAtOnce: 11 }, "Type a whole number from 1 to 10."],
    ] as const) {
      const r = await s.put({ baseUrl: fake.url, runLimits: bad });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error });
    }
    // AC-B301: the step time and the part time are gone, so their old keys are no input.
    res = await s.put({ baseUrl: fake.url, runLimits: { sessionContextCap: 200_000 } });
    expect((await res.json()).runLimits).toEqual({ ...all, sessionContextCap: 200_000 });
    res = await s.put({ baseUrl: fake.url, runLimits: { sessionContextCap: 100_000 } });
    expect((await res.json()).runLimits).toEqual(all);
    s.settings.close();
    const again = setup();
    expect((await again.get()).runLimits).toEqual(all);
    again.settings.close();
    // A broken stored value reads as unset, so the defaults apply.
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), runLimits: { sessionTurns: 9999 } }));
    expect((await setup().get()).runLimits).toEqual(def);
    // AC-B301: the app ignores an old step time or part time in config.json.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), runLimits: { stepMinutes: 30, partMinutes: 60 } }));
    expect((await setup().get()).runLimits).toEqual(def);
  });

  test("markSeverity saves without a Bitbucket request and persists across a restart", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    expect((await s.get()).markSeverity).toBe(true);
    const before = fake.requests.length;
    const res = await s.put({ baseUrl: fake.url, markSeverity: false });
    expect(res.status).toBe(200);
    expect((await res.json()).markSeverity).toBe(false);
    expect(fake.requests.length).toBe(before);
    // A PUT without markSeverity keeps the stored value.
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).markSeverity).toBe(false);
    expect((await s.put({ baseUrl: fake.url, markSeverity: "no" })).status).toBe(400);
    s.settings.close();
    const again = setup();
    expect(await again.get()).toMatchObject({ markSeverity: false, markAi: false });
    expect(again.settings.config()?.markSeverity).toBe(false);
  });

  test("the session opt-in starts off, saves without a Bitbucket request, and a PUT without it keeps it", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    expect((await s.get()).sessions).toBe(false);
    expect(s.settings.sessions()).toBe(false);
    const before = fake.requests.length;
    expect(await (await s.put({ baseUrl: fake.url, sessions: true })).json()).toMatchObject({ sessions: true });
    expect(fake.requests.length).toBe(before);
    expect(s.settings.sessions()).toBe(true);
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).sessions).toBe(true);
    expect((await s.put({ baseUrl: fake.url, sessions: "yes" })).status).toBe(400);
    // Off removes the key, as for the other default-off switches.
    expect(await (await s.put({ baseUrl: fake.url, sessions: false })).json()).toMatchObject({ sessions: false });
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).sessions).toBeUndefined();
  });

  test("ps4-plan.md section 0: the usage resume starts off, saves without a Bitbucket request, and a PUT without it keeps it", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const file = join(dir, "config.json");
    expect([(await s.get()).usageResume, s.settings.usageResume()]).toEqual([false, false]);
    const before = fake.requests.length;
    expect(await (await s.put({ baseUrl: fake.url, usageResume: true })).json()).toMatchObject({ usageResume: true });
    expect([fake.requests.length, s.settings.usageResume()]).toEqual([before, true]);
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8")).usageResume).toBe(true);
    expect((await s.put({ baseUrl: fake.url, usageResume: "yes" })).status).toBe(400);
    s.settings.close();
    const again = setup();
    expect([(await again.get()).usageResume, again.settings.usageResume()]).toEqual([true, true]);
    expect(await (await again.put({ baseUrl: fake.url, usageResume: false })).json()).toMatchObject({ usageResume: false });
    expect(JSON.parse(readFileSync(file, "utf8")).usageResume).toBeUndefined();
  });

  test("the attachment policy question starts on, an old config asks, and off is stored until the user turns it on", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const file = join(dir, "config.json");
    // A config from before the switch has no key, so the first include after the upgrade still asks.
    expect(JSON.parse(readFileSync(file, "utf8")).askAttachments).toBeUndefined();
    expect((await s.get()).askAttachments).toBe(true);
    const before = fake.requests.length;
    expect(await (await s.put({ baseUrl: fake.url, askAttachments: false })).json()).toMatchObject({ askAttachments: false });
    expect(fake.requests.length).toBe(before);
    expect(JSON.parse(readFileSync(file, "utf8")).askAttachments).toBe(false);
    // A PUT without the key keeps the acknowledgement.
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8")).askAttachments).toBe(false);
    expect((await s.put({ baseUrl: fake.url, askAttachments: "no" })).status).toBe(400);
    s.settings.close();
    expect((await setup().get()).askAttachments).toBe(false);
    // On removes the key, so the default applies again.
    const again = setup();
    expect(await (await again.put({ baseUrl: fake.url, askAttachments: true })).json()).toMatchObject({ askAttachments: true });
    expect(JSON.parse(readFileSync(file, "utf8")).askAttachments).toBeUndefined();
    // A broken value reads as absent and asks.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), askAttachments: "off" }));
    again.settings.close();
    expect((await setup().get()).askAttachments).toBe(true);
  });

  test("Jira attachments in PR runs start off, need the policy answer, and turn off when the policy question turns on", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const file = join(dir, "config.json");
    const stored = () => JSON.parse(readFileSync(file, "utf8")).autoAttachments;
    const state = async () => {
      const d = await s.get();
      return [d.askAttachments, d.autoAttachments, s.settings.autoAttachments()];
    };
    expect(await state()).toEqual([true, false, false]);
    // While the policy question is on, the switch stays off.
    expect(await (await s.put({ baseUrl: fake.url, autoAttachments: true })).json()).toMatchObject({ autoAttachments: false });
    expect(stored()).toBeUndefined();
    const before = fake.requests.length;
    // The policy dialog saves both.
    expect((await s.put({ baseUrl: fake.url, askAttachments: false, autoAttachments: true })).status).toBe(200);
    expect([fake.requests.length, stored(), await state()]).toEqual([before, true, [false, true, true]]);
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(stored()).toBe(true);
    expect((await s.put({ baseUrl: fake.url, autoAttachments: "yes" })).status).toBe(400);
    expect((await s.put({ baseUrl: fake.url, autoAttachments: false })).status).toBe(200);
    expect([stored(), await state()]).toEqual([undefined, [false, false, false]]);
    expect((await s.put({ baseUrl: fake.url, autoAttachments: true })).status).toBe(200);
    expect(await state()).toEqual([false, true, true]);
    // On for the policy question turns the switch off.
    expect((await s.put({ baseUrl: fake.url, askAttachments: true })).status).toBe(200);
    expect([stored(), await state()]).toEqual([undefined, [true, false, false]]);
    // A hand edit without the policy answer reads as off.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), autoAttachments: true }));
    s.settings.close();
    const again = setup();
    expect([(await again.get()).autoAttachments, again.settings.autoAttachments()]).toEqual([false, false]);
  });

  test("the plan check starts on, off is stored, and on removes the key (spec.md section 6.22.10)", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const file = join(dir, "config.json");
    expect(JSON.parse(readFileSync(file, "utf8")).taskPlanCheck).toBeUndefined();
    expect((await s.get()).taskPlanCheck).toBe(true);
    expect(await (await s.put({ baseUrl: fake.url, taskPlanCheck: false })).json()).toMatchObject({ taskPlanCheck: false });
    expect(JSON.parse(readFileSync(file, "utf8")).taskPlanCheck).toBe(false);
    // A PUT without the key keeps the value.
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8")).taskPlanCheck).toBe(false);
    expect((await s.put({ baseUrl: fake.url, taskPlanCheck: "no" })).status).toBe(400);
    expect(await (await s.put({ baseUrl: fake.url, taskPlanCheck: true })).json()).toMatchObject({ taskPlanCheck: true });
    expect(JSON.parse(readFileSync(file, "utf8")).taskPlanCheck).toBeUndefined();
  });

  test("the early PR texts start off, on is stored, and off removes the key (pr-texts-per-repo.md section 2.4)", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const file = join(dir, "config.json");
    expect([(await s.get()).taskPrTexts, s.settings.config()?.taskPrTexts]).toEqual([false, undefined]);
    expect(await (await s.put({ baseUrl: fake.url, taskPrTexts: true })).json()).toMatchObject({ taskPrTexts: true });
    expect(JSON.parse(readFileSync(file, "utf8")).taskPrTexts).toBe(true);
    // A PUT without the key keeps the value.
    expect((await s.put({ baseUrl: fake.url, markAi: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8")).taskPrTexts).toBe(true);
    expect((await s.put({ baseUrl: fake.url, taskPrTexts: "yes" })).status).toBe(400);
    expect(await (await s.put({ baseUrl: fake.url, taskPrTexts: false })).json()).toMatchObject({ taskPrTexts: false });
    expect(JSON.parse(readFileSync(file, "utf8")).taskPrTexts).toBeUndefined();
  });

  test("GET gives the two shipped profiles with their full prompts", async () => {
    const { profiles } = await setup().get();
    expect(profiles.map((p) => p.id)).toEqual(["general", "explain"]);
    expect(profiles[0]?.prompt).toStartWith("Find problems that this change adds");
    expect(profiles).toEqual(SHIPPED_PROFILES);
  });

  const custom: Profile = {
    id: "perf",
    name: "Performance",
    note: "Hot paths",
    prompt: "Find slow code.",
    explain: false,
    docs: false,
    languageChecks: false,
    jiraFamily: false,
    waitJira: false,
    maxTurns: 20,
    skills: [],
    alwaysSkills: [],
    mcp: [],
    model: null,
    effort: null,
    advisor: null,
    advisorInReviews: true,
    reviewer: { model: null, effort: null, mode: "auto" },
    modules: [],
    volume: "balanced",
    verifier: { mode: "on", model: null, effort: null },
    variants: [],
  };

  test("saved profiles and checkSeconds persist offline, with no secret in config.json", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const before = fake.requests.length;
    fake.stop();
    const res = await s.put({ baseUrl: fake.url, profiles: [custom], checkSeconds: 300 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ profiles: [custom], checkSeconds: 300 });
    expect(fake.requests.length).toBe(before);
    const text = readFileSync(join(dir, "config.json"), "utf8");
    expect(text).not.toContain(FAKE_TOKEN);
    expect(JSON.parse(text)).toMatchObject({ profiles: [custom], checkSeconds: 300 });
    expect(s.settings.profiles()).toEqual([custom]);
    expect(s.settings.checkMs()).toBe(300_000);
    // A PUT without the fields keeps them.
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    s.settings.close();
    const again = setup();
    expect(await again.get()).toMatchObject({ profiles: [custom], checkSeconds: 300 });
  });

  test("invalid profile lists and intervals give 400 and store nothing", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    for (const body of [
      { profiles: [custom, { ...custom, name: "Other" }] },
      { profiles: [{ ...custom, maxTurns: 1 }] },
      { profiles: [{ ...custom, maxTurns: 2001 }] },
      { profiles: [] },
      { profiles: [{ ...custom, id: "Bad ID" }] },
      { checkSeconds: 45 },
    ]) {
      const res = await s.put({ baseUrl: fake.url, ...body });
      expect(res.status).toBe(400);
    }
    expect(readConfig(dir)).not.toHaveProperty("profiles");
    expect(readConfig(dir)).not.toHaveProperty("checkSeconds");
  });

  test("a profile turn cap of 2000 saves", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const res = await s.put({ baseUrl: fake.url, profiles: [{ ...custom, maxTurns: 2000 }] });
    expect(res.status).toBe(200);
    expect(s.settings.profiles()[0]?.maxTurns).toBe(2000);
    s.settings.close();
  });

  // AC-B205, AC-B206: the advisor field and its save rule (docs/plans/review-v2/advisor.md).
  test("the advisor saves when it ranks at or above the main models, and a profile without it reads as off", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const sonnet = { ...custom, model: "sonnet" };
    for (const [p, error] of [
      [{ ...custom, advisor: "haiku" }, "Performance: A Haiku model cannot be an advisor."],
      [{ ...custom, advisor: "claude-haiku-5-5" }, "Performance: A Haiku model cannot be an advisor."],
      [
        { ...custom, model: "opus", advisor: "sonnet" },
        "Performance: The advisor ranks below the model opus. Pick an advisor at or above it.",
      ],
      [
        { ...sonnet, advisor: "opus", verifier: { ...custom.verifier, model: "claude-fable-5-2" } },
        "Performance: The advisor ranks below the model claude-fable-5-2. Pick an advisor at or above it.",
      ],
      [{ ...custom, advisor: "-x" }, null],
    ] as const) {
      const res = await s.put({ baseUrl: fake.url, profiles: [p] });
      expect(res.status).toBe(400);
      if (error) expect(((await res.json()) as { error: string }).error).toBe(error);
    }
    expect(readConfig(dir)).not.toHaveProperty("profiles");
    for (const p of [
      { ...sonnet, advisor: "opus" },
      { ...sonnet, advisor: "sonnet" },
      { ...custom, model: "claude-opus-5-5", advisor: "fable" },
      // The app does not know the default model of the user.
      { ...custom, advisor: "opus" },
      { ...custom, model: "opus", advisor: "claude-opus-5-5" },
    ]) {
      const res = await s.put({ baseUrl: fake.url, profiles: [p] });
      expect(res.status).toBe(200);
      expect(s.settings.profiles()[0]?.advisor).toBe(p.advisor);
    }
    // A shipped profile stores an advisor other than the shipped fable as an edited field. A stored custom profile from before the
    // field reads as off.
    const general = SHIPPED_PROFILES[0] as Profile;
    expect((await s.put({ baseUrl: fake.url, profiles: [{ ...general, advisor: "opus" }] })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).profiles).toEqual([
      { id: "general", advisor: "opus", edited: { advisor: expect.any(String) } },
    ]);
    s.settings.close();
    const file = join(dir, "config.json");
    const { advisor: _, ...old } = custom;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), profiles: [old] }));
    expect((await setup().get()).profiles).toEqual([custom]);
  });

  test("profiles null restores the shipped profiles", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN, profiles: [custom] })).status).toBe(200);
    expect((await s.get()).profiles).toEqual([custom]);
    const res = await s.put({ baseUrl: fake.url, profiles: null });
    expect(res.status).toBe(200);
    expect((await res.json()).profiles).toEqual(SHIPPED_PROFILES);
    expect(readConfig(dir)).not.toHaveProperty("profiles");
  });

  test("a hand-broken profiles block falls back to the shipped profiles and keeps the rest", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN, notifications: true })).status).toBe(200);
    s.settings.close();
    const file = join(dir, "config.json");
    const broken = { ...JSON.parse(readFileSync(file, "utf8")), profiles: [{ id: "x" }], checkSeconds: "fast" };
    writeFileSync(file, JSON.stringify(broken));
    const again = setup();
    expect(await again.get()).toMatchObject({ baseUrl: fake.url, notifications: true, profiles: SHIPPED_PROFILES, checkSeconds: 60 });
  });

  test("an invalid profile goes to config.json.bak before a save drops it; an invalid file keeps its copy too", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    try {
      const s = setup();
      expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
      s.settings.close();
      const file = join(dir, "config.json");
      const mine = { ...SHIPPED_PROFILES[0], id: "mine", name: "Mine" };
      // One custom profile with a field that no longer parses.
      const text = JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), profiles: [{ ...mine, maxTurns: "many" }] });
      writeFileSync(file, text);
      // The settings read config.json at the first use.
      const again = setup();
      expect((await again.get()).profiles).toEqual(SHIPPED_PROFILES);
      expect(lines.join("\n")).toContain("Ignored the invalid profiles in config.json");
      expect((await again.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
      expect(readFileSync(join(dir, "config.json.bak"), "utf8")).toBe(text);
      expect(JSON.parse(readFileSync(join(dir, "config.json.bak"), "utf8")).profiles[0].id).toBe("mine");
      // A second start with the same file makes no second copy.
      for (const x of opened.splice(0)) x.close();
      writeFileSync(file, text);
      await setup().get();
      expect(existsSync(join(dir, "config.json.1.bak"))).toBe(false);
      // A file that is not JSON keeps a copy under the next free name. The first copy stays.
      for (const x of opened.splice(0)) x.close();
      writeFileSync(file, "{ not json");
      await setup().get();
      expect(readFileSync(join(dir, "config.json.1.bak"), "utf8")).toBe("{ not json");
      expect(readFileSync(join(dir, "config.json.bak"), "utf8")).toBe(text);
    } finally {
      spy.mockRestore();
    }
  });

  // The shipped profiles of PROFILES_VERSION 6, and the version 4 Over-engineering and Security profiles that version 5 retires.
  const [general, explain] = SHIPPED_PROFILES as [Profile, Profile];
  const over = RETIRED_PROFILES.over as Profile;
  const security = RETIRED_PROFILES.security as Profile;
  const OLD_GENERAL =
    "Find defects in the change: wrong logic, missed edge cases, races and lock order, resource leaks, error handling, and effects on callers outside the diff.";
  const OLD_OVER =
    "Find code that the change can delete or simplify: abstractions with one use, code that the standard library or the platform already gives, unneeded dependencies, settings for fixed values, and dead code.";
  const V4_GENERAL = `${OLD_GENERAL}\nWhen the change fixes a bug in one place, Grep the other callers of the same code. A caller with the same bug is a finding.`;
  const V4_EXPLAIN =
    "Explain the change for a reviewer: what it does, why, and which parts need attention. Ask a question where the intent is not clear. Report no findings.";
  // A profile as a config stored it before version 5: without modules, volume, verifier, and variants.
  const v4stored = (p: Profile, o: Partial<Profile> = {}) => {
    const { modules: _m, volume: _v, verifier: _r, jiraFamily: _j, variants: _x, ...rest } = { ...p, ...o };
    return rest;
  };
  const v4 = {
    general: v4stored(general, {
      name: "General",
      note: "Correctness, concurrency, effects outside the diff",
      prompt: V4_GENERAL,
      effort: null,
      reviewer: { model: null, effort: null, mode: "auto" },
    }),
    explain: v4stored(explain, { note: "Summary and questions only, at lower cost", prompt: V4_EXPLAIN, effort: null, maxTurns: 50 }),
    over: v4stored(over),
    security: v4stored(security),
  };
  // A profile as a config stored it before version 3: also without languageChecks.
  const stored = (p: ReturnType<typeof v4stored>, o: Partial<Profile> = {}) => {
    const { languageChecks: _, ...rest } = { ...p, ...o };
    return rest;
  };
  const v2 = {
    general: stored(v4.general, { prompt: OLD_GENERAL }),
    over: stored(v4.over, { prompt: OLD_OVER }),
    security: stored(v4.security),
  };
  const v1 = { general: { ...v2.general, maxTurns: 40 }, over: { ...v2.over, maxTurns: 40 }, security: { ...v2.security, maxTurns: 40 } };
  // A version 3 config stores every field. The version 3 upgrade skipped each profile with an edit, so it kept its version 2 values.
  const v3 = {
    general: { ...v2.general, languageChecks: false },
    over: { ...v2.over, languageChecks: false },
    security: { ...v2.security, languageChecks: false },
  };
  // Run setup edits. No upgrade changes them.
  const setupEdits = {
    skills: ["test-check", "e2e-plugin:style"],
    alwaysSkills: ["test-check"],
    mcp: [{ server: "fake-docs", tools: ["search", "lookup"] }],
    model: "opus",
    effort: "high" as const,
    reviewer: { model: "sonnet", effort: "low" as const, mode: "always" as const },
  };
  // general after an unedited Over-engineering profile retired: the shipped modules and simplify.
  const withSimplify = { ...general, modules: [...general.modules, "simplify" as const] };
  const oldConfig = async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    s.settings.close();
    const file = join(dir, "config.json");
    const { profilesVersion, ...old } = JSON.parse(readFileSync(file, "utf8"));
    expect(profilesVersion).toBe(PROFILES_VERSION);
    // version undefined: a config from before PROFILES_VERSION.
    const write = (version: number | undefined, profiles: unknown[]) =>
      writeFileSync(file, JSON.stringify({ ...old, ...(version === undefined ? {} : { profilesVersion: version }), profiles }));
    const load = async () => {
      const s = setup();
      const { profiles } = await s.get();
      s.settings.close();
      return profiles;
    };
    return { file, write, load };
  };

  test("a config from before PROFILES_VERSION jumps to the current shipped values field by field and keeps edited fields", async () => {
    const { file, write } = await oldConfig();
    const v1explain = { ...v4.explain, maxTurns: 12 };
    write(undefined, [v1.general, { ...v1.over, note: "My note" }, { ...v1.security, maxTurns: 30 }, v1explain, stored(v4stored(custom))]);
    const upgraded = [general, { ...over, note: "My note" }, { ...security, maxTurns: 30 }, explain, custom];
    const again = setup();
    expect((await again.get()).profiles).toEqual(upgraded);
    // A save stamps the version, so a cap of 40 set after the update stays.
    expect((await again.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    // The unedited shipped profiles store only their ID. The other profiles store every field.
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [{ id: "general" }, upgraded[1], upgraded[2], { id: "explain" }, custom],
      profilesVersion: PROFILES_VERSION,
    });
    expect(readConfig(dir)?.profiles).toEqual(upgraded);
    const oldGeneral = { ...general, maxTurns: 40 };
    expect((await again.put({ baseUrl: fake.url, profiles: [oldGeneral] })).status).toBe(200);
    again.settings.close();
    expect((await setup().get()).profiles).toEqual([oldGeneral]);
  });

  test("a version 2 config gets the new values field by field, and its unedited Security and Over-engineering profiles retire", async () => {
    const { write, load } = await oldConfig();
    write(2, [v2.general, v2.over, v2.security, v4.explain, stored(v4stored(custom))]);
    expect(await load()).toEqual([withSimplify, explain, custom]);
    // Version 2 upgraded the version 1 caps. A cap of 40 in a version 2 config was set back on purpose. The other fields still upgrade.
    write(2, [v1.general, v4.over, { ...v2.security, note: "Mine" }]);
    expect(await load()).toEqual([
      { ...withSimplify, maxTurns: 40 },
      { ...security, note: "Mine" },
    ]);
  });

  test("a profile with run setup edits and the old shipped prompt gets the new prompt and language checks, and keeps its setup", async () => {
    const { write, load } = await oldConfig();
    write(2, [
      { ...v2.general, ...setupEdits },
      { ...v2.over, ...setupEdits },
      { ...v2.security, ...setupEdits },
    ]);
    expect(await load()).toEqual([
      { ...general, ...setupEdits },
      { ...over, ...setupEdits },
      { ...security, ...setupEdits },
    ]);
  });

  test("an edited prompt stays; language checks arrive only when the config predates them", async () => {
    const { write, load } = await oldConfig();
    write(2, [
      { ...v2.general, prompt: "My prompt" },
      { ...v2.over, prompt: "My cuts" },
    ]);
    expect(await load()).toEqual([
      { ...general, prompt: "My prompt" },
      { ...over, prompt: "My cuts" },
    ]);
    // In a version 3 config, an edited prompt does not show whether the user switched the checks off.
    write(3, [{ ...v3.general, prompt: "My prompt" }]);
    expect(await load()).toEqual([{ ...general, prompt: "My prompt", languageChecks: false }]);
  });

  test("a version 3 config upgrades the profiles that the version 3 upgrade skipped", async () => {
    const { write, load } = await oldConfig();
    write(3, [{ ...v3.general, ...setupEdits }, { ...v3.over, ...setupEdits }, { ...v3.security, ...setupEdits }, v4.explain]);
    // The version 2 prompt shows that the version 3 upgrade skipped General and Over-engineering.
    // Security kept its prompt in version 3, so no field tells a skipped profile from one with the checks switched off.
    expect(await load()).toEqual([
      { ...general, ...setupEdits },
      { ...over, ...setupEdits },
      { ...security, ...setupEdits, languageChecks: false },
      explain,
    ]);
    // The version 3 prompt shows that the version 3 upgrade replaced General. The user switched the checks off after it.
    write(3, [{ ...v4.general, languageChecks: false, note: "Mine" }]);
    expect(await load()).toEqual([{ ...general, languageChecks: false, note: "Mine" }]);
  });

  test("custom profiles keep every field, also the prompt and the turn cap of an old shipped profile", async () => {
    const { write, load } = await oldConfig();
    const lookalike = { ...v1.general, id: "mine", name: "Mine" };
    const parsed: Profile = {
      ...lookalike,
      languageChecks: false,
      jiraFamily: false,
      modules: [],
      volume: "balanced",
      verifier: { mode: "on", model: null, effort: null },
      variants: [],
    };
    write(undefined, [stored(v4stored(custom)), lookalike]);
    expect(await load()).toEqual([custom, parsed]);
    write(3, [stored(v4stored(custom)), { ...lookalike, languageChecks: false }]);
    expect(await load()).toEqual([custom, parsed]);
  });

  test("the upgrade runs once: after a save stamps the version, a value set back on purpose stays", async () => {
    const { file, write, load } = await oldConfig();
    write(2, [{ ...v2.general, ...setupEdits }]);
    const upgraded = [{ ...general, ...setupEdits }];
    // Each load before the first save gives the same result.
    expect(await load()).toEqual(upgraded);
    const again = setup();
    expect((await again.get()).profiles).toEqual(upgraded);
    expect((await again.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    // effort "high" differs from the shipped effort "medium", so the file keeps it.
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [{ id: "general", ...setupEdits }],
      profilesVersion: PROFILES_VERSION,
    });
    expect(readConfig(dir)?.profiles).toEqual(upgraded);
    const setBack = { ...general, ...setupEdits, prompt: OLD_GENERAL, languageChecks: false, modules: [] };
    expect((await again.put({ baseUrl: fake.url, profiles: [setBack] })).status).toBe(200);
    again.settings.close();
    expect(await load()).toEqual([setBack]);
  });

  // ---------- PROFILES_VERSION 5 (docs/plans/review-v2/spec.md section 1.2) ----------

  test("AC-R11: a version 4 config with unedited Security and Over-engineering profiles upgrades to two profiles; an edited one stays", async () => {
    expect(PROFILES_VERSION).toBe(13);
    const { write, load } = await oldConfig();
    write(4, [v4.general, v4.over, v4.security, v4.explain]);
    const two = await load();
    expect(two).toEqual([withSimplify, explain]);
    expect(two[0]).toMatchObject({
      name: "Review",
      effort: "medium",
      reviewer: { effort: "medium" },
      verifier: { mode: "on", effort: "medium" },
    });
    expect(two[0]?.modules).toEqual(["security", "concurrency", "api", "rules", "intent", "simplify"]);
    // An edited Over-engineering profile stays. The unedited Security profile retires, and general already has the security module.
    write(4, [v4.general, { ...v4.over, note: "Mine" }, v4.security, v4.explain]);
    expect(await load()).toEqual([general, { ...over, note: "Mine" }, explain]);
    // A run setup edit counts as an edit.
    write(4, [v4.general, { ...v4.security, reviewer: { model: null, effort: "low", mode: "auto" } }]);
    expect(await load()).toEqual([general, { ...security, reviewer: { model: null, effort: "low", mode: "auto" } }]);
  });

  test("AC-R12: a version 4 general profile with an edited prompt keeps the prompt and gets the modules, the volume, and the efforts", async () => {
    const { write, load } = await oldConfig();
    write(4, [{ ...v4.general, prompt: "My prompt" }, v4.explain]);
    const [mine] = await load();
    expect(mine).toEqual({ ...general, prompt: "My prompt" });
    expect(mine).toMatchObject({ volume: "balanced", effort: "medium", reviewer: { effort: "medium" }, verifier: { effort: "medium" } });
  });

  // ---------- PROFILES_VERSION 6 (docs/plans/review-v2/spec.md sections 1.2 and 3.4) ----------

  test("AC-X8: a version 4 or 5 Explain profile with an unedited prompt gets the new lens; an edited one keeps it", async () => {
    expect(explain).toMatchObject({ ...EXPLAIN_V2, verifier: { mode: "off" } });
    expect(explain.prompt).toContain("In walkthrough, explain the change by theme.");
    const { write, load } = await oldConfig();
    // Version 5 stored the Explain verifier and the version 4 note, prompt, effort, and turn cap.
    const v5explain = { ...explain, note: "Summary and questions only, at lower cost", prompt: V4_EXPLAIN, effort: null, maxTurns: 50 };
    for (const [version, old] of [
      [4, v4.explain],
      [5, v5explain],
    ] as const) {
      write(version, [v4.general, old]);
      expect((await load())[1]).toEqual(explain);
      // Field by field: an edited prompt stays, and the unedited note, effort, and turn cap upgrade.
      write(version, [v4.general, { ...old, prompt: "My walkthrough" }]);
      expect((await load())[1]).toEqual({ ...explain, prompt: "My walkthrough" });
      write(version, [v4.general, { ...old, maxTurns: 30, effort: "low" }]);
      expect((await load())[1]).toEqual({ ...explain, maxTurns: 30, effort: "low" });
    }
  });

  test("a version 4 config with every profile edited keeps all four", async () => {
    const { write, load } = await oldConfig();
    write(4, [
      { ...v4.general, note: "A" },
      { ...v4.over, note: "B" },
      { ...v4.security, maxTurns: 30 },
      { ...v4.explain, prompt: "C" },
    ]);
    expect(await load()).toEqual([
      { ...general, note: "A" },
      { ...over, note: "B" },
      { ...security, maxTurns: 30 },
      { ...explain, prompt: "C" },
    ]);
  });

  // The Review efforts of PROFILES_VERSION 5 to 7.
  const v7efforts = { effort: "high", reviewer: { model: null, effort: "high", mode: "auto" } } as const;

  test("a version 5 config keeps every profile but Explain, also a profile with the values of a retired one", async () => {
    const { write, load } = await oldConfig();
    const mine: Profile = { ...general, name: "Mine", modules: [] };
    write(5, [{ ...mine, ...v7efforts }, over, security, { ...explain, maxTurns: 50, verifier: { mode: "on" } }]);
    // The turn cap 50 is the version 5 value, so it upgrades. The verifier was edited, so it stays.
    expect(await load()).toEqual([mine, over, security, { ...explain, verifier: { mode: "on", model: null, effort: null } }]);
  });

  test("a version 6 config changes only the unedited Review efforts", async () => {
    const { write, load } = await oldConfig();
    const mine: Profile = { ...general, name: "Mine", modules: [] };
    const old = { ...explain, note: "Summary and questions only, at lower cost", prompt: V4_EXPLAIN, effort: null, maxTurns: 50 };
    write(6, [{ ...mine, ...v7efforts }, over, security, old]);
    expect(await load()).toEqual([mine, over, security, old]);
  });

  // ---------- PROFILES_VERSION 8: Review runs at effort medium (review-quality-2026.md item 2) ----------

  test("a version 6 Review with the old efforts gets medium; an edited effort or reviewer stays", async () => {
    const { write } = await oldConfig();
    write(6, [{ ...general, ...v7efforts }, explain]);
    let s = setup();
    let got = await s.get();
    expect(got.profiles[0]).toMatchObject({ effort: "medium", reviewer: { model: null, effort: "medium", mode: "auto" } });
    expect(got.profileEdits.general).toEqual({ fields: [], newer: [] });
    s.settings.close();
    const reviewer = { model: null, effort: "high", mode: "always" } as const;
    write(6, [{ ...general, effort: "xhigh", reviewer }, explain]);
    s = setup();
    got = await s.get();
    expect(got.profiles[0]).toMatchObject({ effort: "xhigh", reviewer });
    // The edits were made against the version 6 values, so both fields show a newer shipped version.
    expect(got.profileEdits.general).toEqual({ fields: ["effort", "reviewer"], newer: ["effort", "reviewer"] });
    s.settings.close();
  });

  test("a version 7 Review follows the new efforts; a stored effort edit stays and shows the newer shipped value", async () => {
    const { file } = await oldConfig();
    const base = JSON.parse(readFileSync(file, "utf8"));
    const put = (profiles: unknown[]) => writeFileSync(file, JSON.stringify({ ...base, profilesVersion: 7, profiles }));
    put([{ id: "general" }, { id: "explain" }]);
    let s = setup();
    let got = await s.get();
    expect(got.profiles[0]).toMatchObject({ effort: "medium", reviewer: { model: null, effort: "medium", mode: "auto" } });
    expect(got.profileEdits.general).toEqual({ fields: [], newer: [] });
    s.settings.close();
    // An edit made at version 7 holds the hash of the version 7 value "high".
    const highHash = shippedHash("high");
    put([{ id: "general", effort: "max", edited: { effort: highHash } }, { id: "explain" }]);
    s = setup();
    got = await s.get();
    expect(got.profiles[0]).toMatchObject({ effort: "max", reviewer: { effort: "medium" } });
    expect(got.profileEdits.general).toEqual({ fields: ["effort"], newer: ["effort"] });
    // A save keeps the edit and its old hash, and stamps the current version.
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    s.settings.close();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [{ id: "general", effort: "max", edited: { effort: highHash } }, { id: "explain" }],
      profilesVersion: PROFILES_VERSION,
    });
  });

  // ---------- PROFILES_VERSION 9: Review runs with a Fable advisor (docs/plans/review-v2/advisor.md) ----------

  test("a version 6 Review without an advisor gets fable; an edited advisor stays", async () => {
    expect(general.advisor).toBe("fable");
    expect(explain.advisor).toBeNull();
    const { write } = await oldConfig();
    const { advisor: _, ...noAdvisor } = general;
    // Files from before the field have no advisor. A null is the same value.
    for (const old of [noAdvisor, { ...general, advisor: null }]) {
      write(6, [old, explain]);
      const s = setup();
      const got = await s.get();
      s.settings.close();
      expect(got.profiles[0]).toEqual(general);
      expect(got.profileEdits.general).toEqual({ fields: [], newer: [] });
    }
    write(6, [{ ...general, advisor: "opus" }, explain]);
    const s = setup();
    const got = await s.get();
    s.settings.close();
    expect(got.profiles[0]).toMatchObject({ advisor: "opus" });
    expect(got.profileEdits.general).toEqual({ fields: ["advisor", "advisorInReviews"], newer: ["advisor", "advisorInReviews"] });
  });

  test("a version 8 Review follows the new advisor; a stored advisor edit stays; Off saved at version 9 stays Off", async () => {
    const { file } = await oldConfig();
    const base = JSON.parse(readFileSync(file, "utf8"));
    const put = (profiles: unknown[]) => writeFileSync(file, JSON.stringify({ ...base, profilesVersion: 8, profiles }));
    put([{ id: "general" }, { id: "explain" }]);
    let s = setup();
    let got = await s.get();
    expect(got.profiles[0]).toMatchObject({ advisor: "fable" });
    expect(got.profiles[1]).toMatchObject({ advisor: null });
    s.settings.close();
    // An edit made at version 8 holds the hash of the version 8 value null.
    const offHash = shippedHash(null);
    put([{ id: "general", advisor: "opus", edited: { advisor: offHash } }, { id: "explain" }]);
    s = setup();
    got = await s.get();
    expect(got.profiles[0]).toMatchObject({ advisor: "opus" });
    expect(got.profileEdits.general).toEqual({ fields: ["advisor", "advisorInReviews"], newer: ["advisor", "advisorInReviews"] });
    s.settings.close();
    // Off is now an edit. The file keeps it, and a reload keeps it.
    s = setup();
    expect((await s.put({ baseUrl: fake.url, profiles: [{ ...general, advisor: null }, explain] })).status).toBe(200);
    s.settings.close();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [{ id: "general", advisor: null }, { id: "explain" }],
      profilesVersion: PROFILES_VERSION,
    });
    s = setup();
    got = await s.get();
    s.settings.close();
    expect(got.profiles[0]).toEqual({ ...general, advisor: null });
    expect(got.profileEdits.general).toEqual({ fields: ["advisor"], newer: [] });
  });

  // ---------- PROFILES_VERSION 10: Review and Explain add the Jira parent and sub-tasks (jira-context.md WP-JC6) ----------

  test("a version 6 Review and Explain without the Jira family get it, also with other edits", async () => {
    expect([general.jiraFamily, explain.jiraFamily]).toEqual([true, true]);
    const { write } = await oldConfig();
    const { jiraFamily: _g, ...oldGeneral } = general;
    const { jiraFamily: _e, ...oldExplain } = explain;
    // Files from before the field have no jiraFamily. A false is the same value.
    for (const old of [
      [oldGeneral, oldExplain],
      [
        { ...general, jiraFamily: false },
        { ...explain, jiraFamily: false },
      ],
    ]) {
      write(6, old);
      const s = setup();
      const got = await s.get();
      s.settings.close();
      expect(got.profiles).toEqual([general, explain]);
      expect(got.profileEdits.general).toEqual({ fields: [], newer: [] });
    }
    // An Explain profile with another edit still follows the new value.
    write(6, [
      { ...general, jiraFamily: false, note: "Mine" },
      { ...explain, jiraFamily: false, maxTurns: 70 },
    ]);
    const s = setup();
    const got = await s.get();
    s.settings.close();
    expect(got.profiles).toEqual([
      { ...general, note: "Mine" },
      { ...explain, maxTurns: 70 },
    ]);
  });

  test("a version 9 Review follows the new Jira family default; off saved at version 10 stays off", async () => {
    const { file } = await oldConfig();
    const base = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...base, profilesVersion: 9, profiles: [{ id: "general" }, { id: "explain" }] }));
    let s = setup();
    let got = await s.get();
    s.settings.close();
    expect(got.profiles.map((p) => p.jiraFamily)).toEqual([true, true]);
    s = setup();
    expect((await s.put({ baseUrl: fake.url, profiles: [{ ...general, jiraFamily: false }, explain] })).status).toBe(200);
    s.settings.close();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [{ id: "general", jiraFamily: false, edited: { jiraFamily: shippedHash(true) } }, { id: "explain" }],
      profilesVersion: PROFILES_VERSION,
    });
    s = setup();
    got = await s.get();
    s.settings.close();
    expect(got.profiles[0]).toEqual({ ...general, jiraFamily: false });
    expect(got.profileEdits.general).toEqual({ fields: ["jiraFamily"], newer: [] });
  });

  // ---------- PROFILES_VERSION 11: Review shows low-confidence findings (user decision of 2026-12-22, review-ledger.md) ----------

  test("version 11: Review gets show-unsure, untouched, with other edits, and with other switches on", async () => {
    expect([general.variants, explain.variants]).toEqual([["show-unsure", "test-pass"], []]);
    const { file, write } = await oldConfig();
    const none = shippedHash([]);
    const own: Profile = { ...custom, variants: ["spec-focus"] };
    for (const [version, old, want] of [
      [10, { id: "general" }, general],
      [10, { id: "general", maxTurns: 150, edited: { maxTurns: shippedHash(100) } }, { ...general, maxTurns: 150 }],
      [
        10,
        { id: "general", variants: ["spec-focus", "what-else"], edited: { variants: none } },
        { ...general, variants: ["show-unsure", "spec-focus", "test-pass"] },
      ],
      [10, { id: "general", variants: ["show-unsure"], edited: { variants: none } }, general],
      [6, { ...general, variants: [], note: "Mine" }, { ...general, note: "Mine" }],
      [6, { ...general, variants: ["twice"] }, { ...general, variants: ["show-unsure", "test-pass", "twice"] }],
    ] as const) {
      // Explain and the user's own profiles get no change.
      write(version, [old, version === 6 ? explain : { id: "explain" }, own]);
      const s = setup();
      expect((await s.get()).profiles).toEqual([want, explain, own] as Profile[]);
      // A save stamps the version, and a reload gives the same profiles.
      expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
      s.settings.close();
      expect(JSON.parse(readFileSync(file, "utf8")).profilesVersion).toBe(PROFILES_VERSION);
      expect(readConfig(dir)?.profiles).toEqual([want, explain, own] as Profile[]);
    }
  });

  test("version 11: show-unsure turned off stays off after a reload, alone and with another switch on", async () => {
    const { file, load } = await oldConfig();
    for (const variants of [[], ["spec-focus"]] as Profile["variants"][]) {
      const s = setup();
      expect((await s.put({ baseUrl: fake.url, profiles: [{ ...general, variants }, explain] })).status).toBe(200);
      s.settings.close();
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ profiles: [{ id: "general", variants }, { id: "explain" }] });
      expect((await load())[0]).toEqual({ ...general, variants });
    }
  });

  // ---------- PROFILES_VERSION 13: Review runs the test pass (user decision of 2026-12-28, test-pass.md) ----------

  test("version 13: Review gets test-pass, untouched and with edits; show-unsure that is off stays off", async () => {
    // A new installation.
    expect((await setup().get()).profiles).toEqual(SHIPPED_PROFILES);
    const { file, write } = await oldConfig();
    const own: Profile = { ...custom, variants: ["spec-focus"] };
    for (const [version, shipped] of [
      [11, ["show-unsure"]],
      [12, ["show-unsure"]],
    ] as const)
      for (const [old, want] of [
        [{ id: "general" }, general],
        [
          { id: "general", maxTurns: 150, prompt: "Mine.", edited: { maxTurns: shippedHash(100), prompt: shippedHash(general.prompt) } },
          { ...general, maxTurns: 150, prompt: "Mine." },
        ],
        // The user turned show-unsure off at this version, alone or with another switch on.
        [
          { id: "general", variants: [], edited: { variants: shippedHash(shipped) } },
          { ...general, variants: ["test-pass"] },
        ],
        [
          { id: "general", variants: ["show-unsure", "twice"], note: "Mine", edited: { variants: shippedHash(shipped) } },
          { ...general, variants: ["show-unsure", "test-pass", "twice"], note: "Mine" },
        ],
      ] as [unknown, Profile][]) {
        write(version, [old, { id: "explain" }, own]);
        const s = setup();
        expect((await s.get()).profiles).toEqual([want, explain, own]);
        expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
        s.settings.close();
        expect(JSON.parse(readFileSync(file, "utf8")).profilesVersion).toBe(PROFILES_VERSION);
        expect(readConfig(dir)?.profiles).toEqual([want, explain, own]);
      }
  });

  // experimental-switches.md section 11: the removed switch What else? turned test-pass off.
  test("version 13: a stored profile with what-else loads and saves without it, and its test pass runs again", async () => {
    const { file, write } = await oldConfig();
    const stored = {
      variants: ["show-unsure", "spec-focus", "test-pass", "what-else"],
      edited: { variants: shippedHash(general.variants) },
    };
    const variants = ["show-unsure", "spec-focus", "test-pass"] as Profile["variants"];
    write(PROFILES_VERSION, [{ id: "general", ...stored }, { id: "explain" }, { ...custom, variants: ["test-pass", "what-else"] }]);
    const want = [{ ...general, variants }, explain, { ...custom, variants: ["test-pass"] }] as Profile[];
    const s = setup();
    const got = (await s.get()).profiles;
    expect(got).toEqual(want);
    expect(got.map(testPass)).toEqual([true, false, true]);
    // A page from before the update can still send the name.
    const sent = got.map((p, i) => (i ? p : { ...p, variants: [...p.variants, "what-else"] })) as Profile[];
    expect((await s.put({ baseUrl: fake.url, profiles: sent })).status).toBe(200);
    s.settings.close();
    expect(readFileSync(file, "utf8")).not.toContain("what-else");
    expect(readConfig(dir)?.profiles).toEqual(want);
  });

  test("version 13: test-pass turned off after the upgrade stays off after each start", async () => {
    const { write, load } = await oldConfig();
    write(12, [{ id: "general" }, { id: "explain" }]);
    const s = setup();
    const [up] = (await s.get()).profiles as [Profile];
    expect(up.variants).toContain("test-pass");
    const off = { ...up, variants: up.variants.filter((v) => v !== "test-pass") };
    expect((await s.put({ baseUrl: fake.url, profiles: [off, explain] })).status).toBe(200);
    s.settings.close();
    for (let start = 0; start < 2; start++) expect((await load())[0]).toEqual(off);
  });

  // ---------- Removed 2026-12-25: five review variants (docs/plans/review-v2/experimental-switches.md section 10) ----------

  test("a stored profile loses only its removed variant and keeps every other edit, after the load and after a save", async () => {
    const { file, write } = await oldConfig();
    const none = shippedHash([]);
    for (const gone of ["architecture", "handoff", "line-history", "twice-small", "verify-first"]) {
      const kept = ["blind-spots", "lists2", "twice"] as Profile["variants"];
      const own: Profile = { ...custom, variants: kept, note: "Mine" };
      const old = (version: number) =>
        version === 6
          ? { ...general, variants: [gone, ...kept], note: "Mine" }
          : { id: "general", variants: [gone, ...kept], note: "Mine", edited: { variants: none, note: shippedHash(general.note) } };
      for (const version of [6, 10, 11, 12, 13]) {
        // Version 11 turned show-unsure on, and version 13 test-pass. A stored list of a later version is the choice of the user.
        const added = [...(version < 11 ? ["show-unsure"] : []), ...(version < 13 ? ["test-pass"] : [])];
        const variants = [...kept, ...added].sort();
        const want = [{ ...general, variants, note: "Mine" }, explain, own] as Profile[];
        write(version, [old(version), version === 6 ? explain : { id: "explain" }, { ...own, variants: [...kept, gone] }]);
        const s = setup();
        const got = (await s.get()).profiles;
        expect({ gone, version, got }).toEqual({ gone, version, got: want });
        expect((await s.put({ baseUrl: fake.url, profiles: got })).status).toBe(200);
        s.settings.close();
        expect(readFileSync(file, "utf8")).not.toContain(`"${gone}"`);
        expect(readConfig(dir)?.profiles).toEqual(want);
      }
    }
  });

  // ---------- PROFILES_VERSION 12: PR reviews run without the advisor (user decision of 2026-12-23, advisor.md) ----------

  test("version 12: the table of advisor.md, each row after the load and after a save and a reload", async () => {
    expect([general.advisorInReviews, explain.advisorInReviews]).toEqual([false, true]);
    const { file, write } = await oldConfig();
    const strip = ({ advisorInReviews: _, ...p }: Profile) => p;
    const [none, fable] = [shippedHash(null), shippedHash("fable")];
    const off = { ...general, advisor: null };
    const opus = { ...general, advisor: "opus", advisorInReviews: true };
    const always = { ...general, advisorInReviews: true };
    const explainOpus = { ...explain, advisor: "opus" };
    const own = (advisor: string | null): Profile => ({ ...custom, advisor });
    const sparse = (advisor: string | null, hash: string) => ({ id: "general", advisor, edited: { advisor: hash } });
    const e = { id: "explain" };
    for (const [version, old, want] of [
      // Never edited.
      [6, [strip(off), strip(explain)], [general, explain]],
      ...[7, 8, 9, 10, 11].map((v) => [v, [{ id: "general" }, e], [general, explain]] as const),
      // The user picked another model.
      [6, [strip(opus), strip(explain)], [opus, explain]],
      [8, [sparse("opus", none), e], [opus, explain]],
      [11, [sparse("opus", fable), e], [opus, explain]],
      // The user picked fable while Off was the shipped value.
      [8, [sparse("fable", none), e], [always, explain]],
      // Off stays Off.
      [11, [sparse(null, fable), e], [off, explain]],
      // Explain and the user's own profiles.
      [11, [{ id: "general" }, { ...e, advisor: "opus", edited: { advisor: none } }], [general, explainOpus]],
      [6, [strip(off), strip(explain), strip(own("fable"))], [general, explain, own("fable")]],
      [11, [{ id: "general" }, e, strip(own("fable"))], [general, explain, own("fable")]],
      [11, [{ id: "general" }, e, strip(own(null))], [general, explain, own(null)]],
    ] as [number, unknown[], Profile[]][]) {
      write(version, old);
      const s = setup();
      const got = await s.get();
      expect(got.profiles).toEqual(want);
      expect(got.profileEdits.general?.newer.includes("advisorInReviews")).toBe(want[0]?.advisorInReviews as boolean);
      expect((await s.put({ baseUrl: fake.url, notifications: version % 2 === 0 })).status).toBe(200);
      s.settings.close();
      expect(JSON.parse(readFileSync(file, "utf8")).profilesVersion).toBe(PROFILES_VERSION);
      expect(readConfig(dir)?.profiles).toEqual(want);
    }
  });

  test("version 12: another advisor picked after the upgrade stays out of reviews until the user ticks the box", async () => {
    const { load } = await oldConfig();
    for (const p of [
      { ...general, advisor: "opus" },
      { ...general, advisorInReviews: true },
    ]) {
      const s = setup();
      expect((await s.put({ baseUrl: fake.url, profiles: [p, explain] })).status).toBe(200);
      s.settings.close();
      expect((await load())[0]).toEqual(p);
    }
  });

  // ---------- jira-wait-attachments.md WP-JW2: the profile switch waitJira, off by default without a version bump ----------

  test("waitJira: shipped off; a file without the field loads off and unedited; on saves as an edit; a bad value is refused", async () => {
    expect([general.waitJira, explain.waitJira, custom.waitJira]).toEqual([false, false, false]);
    const { file, write } = await oldConfig();
    const strip = ({ waitJira: _, ...p }: Profile) => p;
    for (const version of [6, PROFILES_VERSION]) {
      write(version, [general, explain, custom].map(strip));
      const s = setup();
      const got = await s.get();
      s.settings.close();
      expect(got.profiles).toEqual([general, explain, custom]);
      expect([got.profileEdits.general, got.profileEdits.explain]).toEqual([
        { fields: [], newer: [] },
        { fields: [], newer: [] },
      ]);
    }
    let s = setup();
    const on = [{ ...general, waitJira: true }, explain, { ...custom, waitJira: true }];
    expect((await s.put({ baseUrl: fake.url, profiles: on })).status).toBe(200);
    expect((await s.put({ baseUrl: fake.url, profiles: [{ ...general, waitJira: "yes" }, explain] })).status).toBe(400);
    s.settings.close();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      profiles: [
        { id: "general", waitJira: true, edited: { waitJira: shippedHash(false) } },
        { id: "explain" },
        { id: "perf", waitJira: true },
      ],
      profilesVersion: PROFILES_VERSION,
    });
    s = setup();
    const got = await s.get();
    s.settings.close();
    expect(got.profiles).toEqual(on);
    expect(got.profileEdits.general).toEqual({ fields: ["waitJira"], newer: [] });
  });

  // ---------- PROFILES_VERSION 7: a shipped profile stores only its edits ----------

  // Sets shipped values of general for one test, as a later release would.
  const shipLater = (patch: Partial<Profile>) => {
    const was = { ...general };
    Object.assign(general, patch);
    return () => Object.assign(general, was);
  };

  test("an edited Review prompt converts to the prompt alone, resolves to the same profile, and keeps the edit when the shipped prompt changes", async () => {
    const { file, write } = await oldConfig();
    const mine = { ...general, prompt: "My prompt" };
    write(6, [mine, explain, custom]);
    const s = setup();
    expect((await s.get()).profiles).toEqual([mine, explain, custom]);
    expect((await s.get()).profileEdits).toEqual({ general: { fields: ["prompt"], newer: [] }, explain: { fields: [], newer: [] } });
    expect((await s.put({ baseUrl: fake.url, notifications: true })).status).toBe(200);
    s.settings.close();
    const stored = JSON.parse(readFileSync(file, "utf8")).profiles;
    expect(stored).toEqual([{ id: "general", prompt: "My prompt", edited: { prompt: expect.any(String) } }, { id: "explain" }, custom]);
    expect(readConfig(dir)?.profiles).toEqual([mine, explain, custom]);
    // A later release changes the shipped prompt and the turn cap. The edited prompt stays, and the unedited turn cap follows.
    const restore = shipLater({ prompt: "A newer shipped prompt.", maxTurns: 120 });
    try {
      const later = setup();
      const got = await later.get();
      expect(got.profiles[0]).toEqual({ ...general, prompt: "My prompt", maxTurns: 120 });
      expect(got.profileEdits.general).toEqual({ fields: ["prompt"], newer: ["prompt"] });
      expect(got.shippedProfiles[0]?.prompt).toBe("A newer shipped prompt.");
      // A save of the same prompt keeps the notice. A changed prompt is a new edit against the newer shipped prompt.
      const res = await later.put({ baseUrl: fake.url, profiles: got.profiles });
      expect(((await res.json()) as SettingsDto).profileEdits.general?.newer).toEqual(["prompt"]);
      const changed = await later.put({ baseUrl: fake.url, profiles: [{ ...got.profiles[0], prompt: "My prompt 2" }, explain] });
      expect(((await changed.json()) as SettingsDto).profileEdits.general).toEqual({ fields: ["prompt"], newer: [] });
      // Reset to shipped: the saved value equals the shipped value, so the file keeps only the ID.
      expect((await later.put({ baseUrl: fake.url, profiles: [{ ...general }, explain] })).status).toBe(200);
      expect(JSON.parse(readFileSync(file, "utf8")).profiles).toEqual([{ id: "general" }, { id: "explain" }]);
    } finally {
      restore();
    }
  });

  test("a version 5 Explain profile with an edited prompt keeps it and shows that a newer shipped prompt exists", async () => {
    const { write, load } = await oldConfig();
    const v5explain = {
      ...explain,
      note: "Summary and questions only, at lower cost",
      prompt: "My walkthrough",
      effort: null,
      maxTurns: 50,
    };
    write(5, [general, v5explain]);
    expect(await load()).toEqual([general, { ...explain, prompt: "My walkthrough" }]);
    const s = setup();
    expect((await s.get()).profileEdits.explain).toEqual({ fields: ["prompt"], newer: ["prompt"] });
  });

  test("a stored shipped profile with an invalid edit drops the profile list, as before", async () => {
    const { file } = await oldConfig();
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), profiles: [{ id: "general", maxTurns: 1 }] }));
      expect((await setup().get()).profiles).toEqual(SHIPPED_PROFILES);
    } finally {
      spy.mockRestore();
    }
  });

  test("no profile retires without general; an edited general.modules gets no module", async () => {
    const { write, load } = await oldConfig();
    write(4, [v4.over, v4.security, v4.explain]);
    expect(await load()).toEqual([over, security, explain]);
    write(4, [{ ...v4.general, modules: ["tests"] }, v4.over, v4.explain]);
    expect(await load()).toEqual([{ ...general, modules: ["tests"] }, explain]);
  });

  test("the revision of an unchanged version 4 profile stays the same when the new fields hold their defaults", () => {
    // profileRevision of the shipped profiles at commit 510d890 (PROFILES_VERSION 4).
    const before = {
      general: "3a4df4727d3b45ecb2b399e811d6bc1a9d379877122c4137d88e672f6c6789d8",
      over: "99470d18890bea43ecdc96a81c23017594ccd9c19b27927e8a30815acfd8117a",
      security: "2994da6534136157d8a6af436088833bc7c045e349cbdf838efaac0aff6ad13e",
      explain: "ec5819f967fae6d422ce0d2e30632f834d6b76f9b9563a7c81ff7163fecea6aa",
    };
    for (const [id, hash] of Object.entries(before)) expect(profileRevision(profileInput.parse(v4[id as keyof typeof v4]))).toBe(hash);
    const edits = {
      skills: ["a"],
      alwaysSkills: ["a"],
      mcp: [{ server: "s", tools: ["t"] }],
      model: "opus",
      effort: "high",
      reviewer: { model: "sonnet", effort: "low", mode: "always" },
    };
    expect(profileRevision(profileInput.parse({ ...v4.general, ...edits }))).toBe(
      "eff11ed00c2ce5ec5dea8e278425693a9a0d6b0c76784afa8369b4081299ec2f",
    );
    expect(profileRevision(profileInput.parse({ ...v4.general, volume: "quiet" }))).not.toBe(before.general);
  });

  test("401 gives 400 and stores nothing", async () => {
    const s = setup();
    const res = await s.put({ baseUrl: fake.url, token: "wrong-token" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("rejected");
    expect(existsSync(join(dir, "config.json"))).toBe(false);
    expect((await s.get()).tokenStored).toBe(false);
    expect(await s.settings.provider()).toBeNull();
  });

  test("GET never holds the token", async () => {
    const s = setup();
    const res = await s.put({ baseUrl: fake.url, token: FAKE_TOKEN });
    expect(await res.text()).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(await s.get())).not.toContain(FAKE_TOKEN);
  });

  test("foreign origin without token gives 400", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const before = fake.requests.length;
    // Same server, other origin.
    const res = await s.put({ baseUrl: fake.url.replace("127.0.0.1", "localhost") });
    expect(res.status).toBe(400);
    expect(fake.requests.length).toBe(before);
    expect((await s.get()).baseUrl).toBe(fake.url);
  });

  test("plain http to a non-loopback host gives 400", async () => {
    const s = setup();
    const res = await s.put({ baseUrl: "http://bitbucket.invalid", token: FAKE_TOKEN });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("https");
    expect(existsSync(join(dir, "config.json"))).toBe(false);
  });

  test("missing CA file gives 400", async () => {
    const s = setup();
    const res = await s.put({ baseUrl: fake.url, token: FAKE_TOKEN, caFile: join(root, "missing-ca.pem") });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("CA file");
    expect(fake.requests.length).toBe(0);
  });

  test("bad JSON body and URL with extra parts give 400", async () => {
    const s = setup();
    expect((await s.put({ baseUrl: 5 })).status).toBe(400);
    expect((await s.put({ baseUrl: `${fake.url}/?x=1`, token: FAKE_TOKEN })).status).toBe(400);
    expect((await s.put({ baseUrl: "ftp://host", token: FAKE_TOKEN })).status).toBe(400);
  });

  test("a throwing secrets backend reports memory", async () => {
    const fail = () => Promise.reject(new Error("no keyring"));
    const s = setup({ get: fail, set: fail, delete: fail });
    expect((await s.get()).tokenStorage).toBe("os");
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    const got = await s.get();
    expect(got.tokenStorage).toBe("memory");
    expect(got.tokenStored).toBe(true);
  });
});

test("after a PUT the token is absent from the data dir and the log", async () => {
  const lines: string[] = [];
  const capture = (...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  };
  const spies = [spyOn(console, "log").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture)];
  try {
    const s = setup();
    expect((await s.put({ baseUrl: fake.url, token: "wrong-token" })).status).toBe(400);
    expect((await s.put({ baseUrl: fake.url, token: FAKE_TOKEN })).status).toBe(200);
    log(`token is ${FAKE_TOKEN}`);
    s.settings.db()?.run("INSERT INTO sync_checkpoint (scope, updated_at) VALUES ('dashboard', 0)");
    const files = readdirSync(dir);
    expect(files).toContain("config.json");
    expect(files.some((f) => f.endsWith(".sqlite"))).toBe(true);
    for (const f of files) expect(readFileSync(join(dir, f)).includes(FAKE_TOKEN)).toBe(false);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(FAKE_TOKEN);
    expect(lines).toContain("token is [redacted]");
  } finally {
    for (const s of spies) s.mockRestore();
  }
});

describe("Jira settings (plan r2 S-JIRA)", () => {
  let jira: FakeJira;
  beforeEach(() => {
    jira = startFakeJira();
  });
  afterEach(() => jira.stop());

  function jiraSetup(backend?: SecretBackend) {
    const settings = createSettings({ dir, secrets: createSecrets(null), jiraSecrets: createSecrets(backend ?? null, "jira-token") });
    opened.push(settings);
    const app = createApp({ port: PORT, token: SESSION, live: createLive(), settings });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`${ORIGIN}/api/settings${path}`, {
        method,
        headers: { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as SettingsDto & { error?: string } };
    };
    const config = () => JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    return { settings, call, config, bitbucket: () => call("PUT", "", { baseUrl: fake.url, token: FAKE_TOKEN }) };
  }

  test("Jira needs the Bitbucket settings first", async () => {
    const s = jiraSetup();
    expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN })).status).toBe(409);
    expect(jira.requests).toEqual([]);
  });

  test("a Bitbucket PUT keeps the jira block", async () => {
    const s = jiraSetup();
    await s.bitbucket();
    expect((await s.call("PUT", "/jira", { baseUrl: `${jira.url}/`, token: JIRA_TOKEN })).body.jira).toEqual({
      baseUrl: jira.url,
      caFile: null,
      email: null,
      tokenStored: true,
    });
    expect((await s.call("PUT", "", { baseUrl: fake.url, notifications: true })).status).toBe(200);
    expect((await s.call("PUT", "", { baseUrl: fake.url, token: FAKE_TOKEN, markAi: false })).status).toBe(200);
    expect(s.config().jira).toEqual({ baseUrl: jira.url });
    expect((await s.call("GET", "")).body.jira.tokenStored).toBe(true);
  });

  test("same origin reuses the stored token; a new origin needs one", async () => {
    const s = jiraSetup();
    await s.bitbucket();
    await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN });
    const r = await s.call("PUT", "/jira", { baseUrl: `${jira.url}/jira` });
    expect(r.status).toBe(400);
    jira.routes[key("GET", "/jira/rest/api/2/myself")] = { status: 200, body: { name: "jdoe" } };
    expect((await s.call("PUT", "/jira", { baseUrl: `${jira.url}/jira` })).status).toBe(200);
    expect(s.config().jira).toEqual({ baseUrl: `${jira.url}/jira` });
    const other = startFakeJira();
    try {
      expect((await s.call("PUT", "/jira", { baseUrl: other.url })).body.error).toContain("A new Jira URL needs a new token.");
      expect(other.requests).toEqual([]);
    } finally {
      other.stop();
    }
  });

  test("a wrong token, http to a non-loopback host, a redirect, and a missing CA file give 400 and store nothing", async () => {
    const s = jiraSetup();
    await s.bitbucket();
    expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: "wrong" })).body.error).toBe("Jira rejected the token.");
    expect((await s.call("PUT", "/jira", { baseUrl: "http://jira.example.test", token: JIRA_TOKEN })).body.error).toBe(
      "The Jira URL must use https.",
    );
    expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN, caFile: join(dir, "none.pem") })).status).toBe(400);
    jira.routes[key("GET", "/rest/api/2/myself")] = { status: 302, headers: { Location: "https://sso.example.test/" } };
    expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN })).body.error).toBe(
      "Jira check failed: redirect 302: /rest/api/2/myself",
    );
    expect(s.config().jira).toBeUndefined();
    expect((await s.call("GET", "")).body.jira).toEqual({ baseUrl: null, caFile: null, email: null, tokenStored: false });
  });

  test("an empty baseUrl disconnects Jira and deletes the token from the store", async () => {
    const store = new Map<string, string>();
    const backend: SecretBackend = {
      get: async (o) => store.get(o.name) ?? null,
      set: async (o) => void store.set(o.name, o.value),
      delete: async (o) => store.delete(o.name),
    };
    const s = jiraSetup(backend);
    await s.bitbucket();
    await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN });
    expect([...store.entries()]).toEqual([["jira-token", JIRA_TOKEN]]);
    const r = await s.call("PUT", "/jira", { baseUrl: "" });
    expect(r.status).toBe(200);
    expect(r.body.jira).toEqual({ baseUrl: null, caFile: null, email: null, tokenStored: false });
    expect(store.size).toBe(0);
    expect(s.config().jira).toBeUndefined();
    expect(s.config().baseUrl).toBe(fake.url);
    expect(await s.settings.jira()).toBeNull();
  });

  test("Jira Cloud: the email goes to config.json, the token only to the store; a Bitbucket PUT keeps it; disconnect clears both", async () => {
    const cloud = startFakeJira({ cloud: true });
    try {
      const store = new Map<string, string>();
      const backend: SecretBackend = {
        get: async (o) => store.get(o.name) ?? null,
        set: async (o) => void store.set(o.name, o.value),
        delete: async (o) => store.delete(o.name),
      };
      const s = jiraSetup(backend);
      await s.bitbucket();
      const r = await s.call("PUT", "/jira", { baseUrl: cloud.url, token: JIRA_TOKEN, email: ` ${JIRA_EMAIL} ` });
      expect(r.status).toBe(200);
      expect(r.body.jira).toEqual({ baseUrl: cloud.url, caFile: null, email: JIRA_EMAIL, tokenStored: true });
      expect(s.config().jira).toEqual({ baseUrl: cloud.url, email: JIRA_EMAIL });
      expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain(JIRA_TOKEN);
      expect([...store.entries()]).toEqual([["jira-token", JIRA_TOKEN]]);
      expect((await s.call("PUT", "", { baseUrl: fake.url, token: FAKE_TOKEN, markAi: false })).status).toBe(200);
      expect(s.config().jira).toEqual({ baseUrl: cloud.url, email: JIRA_EMAIL });
      cloud.requests.length = 0;
      expect(await (await s.settings.jira())?.check()).toBe("Jordan Doe");
      expect(cloud.requests).toEqual(["GET /rest/api/2/serverInfo", "GET /rest/api/2/myself"]);
      const off = await s.call("PUT", "/jira", { baseUrl: "" });
      expect(off.body.jira).toEqual({ baseUrl: null, caFile: null, email: null, tokenStored: false });
      expect(s.config().jira).toBeUndefined();
      expect(store.size).toBe(0);
    } finally {
      cloud.stop();
    }
  });

  test("Jira deployment mismatch and a bad email give 400 and store nothing", async () => {
    const cloud = startFakeJira({ cloud: true });
    try {
      const s = jiraSetup();
      await s.bitbucket();
      expect((await s.call("PUT", "/jira", { baseUrl: cloud.url, token: JIRA_TOKEN })).body.error).toBe(
        "This is Jira Cloud. Enter your Atlassian account email and an API token.",
      );
      expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN, email: JIRA_EMAIL })).body.error).toBe(
        "This Jira is Server or Data Center. Use a personal access token and no email.",
      );
      const bad = await s.call("PUT", "/jira", { baseUrl: cloud.url, token: JIRA_TOKEN, email: "not-an-email" });
      expect([bad.status, bad.body.error]).toEqual([400, "Invalid Jira settings."]);
      expect(s.config().jira).toBeUndefined();
      expect((await s.call("PUT", "/jira", { baseUrl: jira.url, token: JIRA_TOKEN, email: "" })).body.jira.email).toBeNull();
    } finally {
      cloud.stop();
    }
  });
});

describe("task rules preview over stored PRs", () => {
  const ID = String.raw`[A-Z][A-Z0-9]+-\d+`;

  test("only followed or dashboard PRs that are not archived; a time-out on a stored PR flags its rule", async () => {
    writeConfig(dir, { baseUrl: fake.url, userSlug: "jdoe", notifications: false });
    const settings = createSettings({ dir, secrets: createSecrets(null), taskBudget: { budgetMs: 50, retryBudgetMs: 100 } });
    opened.push(settings);
    const db = settings.db() as Database;
    const insert = (prId: number, followed: number, dashboard: number, archived: number | null, description: string | null) =>
      (
        db
          .query(
            `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head,
              target_head, source_branch, target_branch, updated_date, on_dashboard, followed, archived_at)
            VALUES ('PROJ', 'repo', $prId, $title, $description, 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', 'a', 'b', 'feature', 'main',
              1000, $dashboard, $followed, $archived) RETURNING id`,
          )
          .get({ prId, title: `[ABC-${prId}] Change`, description, followed, dashboard, archived }) as { id: number }
      ).id;
    const followedOnly = insert(1, 1, 0, null, `${"a".repeat(4_000)}!`);
    const dashboardOnly = insert(2, 0, 1, null, null);
    const archived = insert(3, 1, 1, 5, null);
    const neither = insert(4, 0, 0, null, null);
    const app = createApp({ port: PORT, token: SESSION, live: createLive(), settings });
    const res = await app.request(`${ORIGIN}/api/settings/task-rules/preview`, {
      method: "POST",
      headers: { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
      body: JSON.stringify({
        rules: [
          // tests/build/compiled.test.ts tells why not (a+)+$.
          { source: "description", pattern: "((?=(a+))a)+$" },
          { source: "title", pattern: ID },
        ],
        prs: [neither, archived, dashboardOnly, followedOnly],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as TaskPreviewDto;
    expect(body.rules).toEqual([
      { error: null, timedOut: true },
      { error: null, timedOut: false },
    ]);
    expect(body.sample).toBeNull();
    expect(body.prs.map((p) => [p.id, p.prId, p.tasks])).toEqual([
      [dashboardOnly, 2, [{ key: "ABC-2", source: "title" }]],
      [followedOnly, 1, [{ key: "ABC-1", source: "title" }]],
    ]);
  });
});
