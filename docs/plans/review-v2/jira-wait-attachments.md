# Wait for the Jira task, and include Jira attachments in PR runs

Status: designed on 2026-12-18. User answers of 2026-12-18: question 1 yes (a stored copy counts); question 2: read every key the PR names (raise MAX_KEYS from 3 to a safety cap of 10, task-fetch.ts:17), and with the switch on every read key must have text; question 3 yes (Settings > Jira). Question 4 (numbers) uses the recommended values. WP-JW-D, WP-JW1, WP-JA1, WP-JW2, and WP-JW3 are built. WP-JW4 is not started.

## 1. Facts today

- F1 Deadline. One 15 s timer, `JIRA_WAIT_MS` (src/server/review/jobs.ts:363), starts in `startReads` (jobs.ts:1209). It covers the issue reads, the Duplicate and Cloners reads (src/server/context/task-fetch.ts:186-210), and the parent reads of `taskParents` (jobs.ts:1242-1260). The coverage text at jobs.ts:1276 hard-codes 15 s and ignores the test override `jiraWaitMs`.
- F2 Per request. Each HTTP request has its own 30 s timeout (`TIMEOUT_MS`, src/server/context/jira.ts:26, 386). One issue read is 1 GET plus up to 5 comment pages (jira.ts:28, 444-453). It also does 1 parent GET and up to 3 linked reads (task-fetch.ts:214-227).
- F3 No retries anywhere. `call()` sends one fetch (jira.ts:377-399). A failed parent stores `parentIssue: null` (task-fetch.ts:219-224). The parent read takes no deadline signal, so a slow parent delays the save of its issue text (task-fetch.ts:220).
- F4 Read rules. A failed read writes `AUTO_ERR` (task-fetch.ts:298-304). `due()` does not read again within 5 min of a failure. It never reads again after auth, forbidden, not_found, or redirect (task-fetch.ts:18-20, 140-155). `plan()` drops those keys, skipped keys, and task-owned keys before the 3-key cap (task-fetch.ts:159-174).
- F5 A late read is stored for the next run (AC-JC5, jobs.ts:1227-1241). A failed read never fails a run (AC-JC6).
- F6 Gate J7 on the user's Jira Server: full read 137 ms, issue plus comments plus parent 292 ms (integration-check.md:438).
- F7 `review_run.error_kind` has a SQL CHECK (migrations/069_pushback_advice.sql:15), so a new kind needs a table rebuild. `failure("process", text)` has a precedent at jobs.ts:1331. After a failed run, a new click makes a new run. No Retry button exists.
- F8 Build tasks already require the text. Create uses the stored PR text, else one Jira read. A failed read returns 502 and makes no task (src/server/tasks/tasks.ts:2648-2655).
- F9 PR attachments today. A Download click stores a row with include 0 (src/server/context/routes.ts:261-367). "Include in runs" sets include 1 (routes.ts:390-408). The policy dialog asks first while `askAttachments` is on (src/web/review/PolicyDialog.tsx; src/server/config.ts:50-51). `includer()` applies the run caps (src/server/context/task-file.ts:161-202; src/shared/dto.ts:1258-1266). Build tasks include every file that passes `listedOnly` when `askAttachments` is off (tasks.ts:2657-2676).
- F10 Prompt and eval. PR runs get one prompt line when files exist (src/server/review/prompt.ts:86). The hash test pins that line (tests/review/prompt.test.ts:536, 586-598). Text files get the UNTRUSTED banner. Images and PDFs are copied as they are, with no banner (src/server/review/workspace.ts:444-451). The eval refuses Jira settings (scripts/eval/run.ts:850) and leaves attachment files out (run.ts:922).

## 2. Design 1: profile switch "Wait for the Jira task" (`waitJira`, default off)

- Field: `profileInput.waitJira`, `z.boolean().default(false)`, beside `jiraFamily` (dto.ts:301). `profileRevision` adds "waitjira" only when the switch is on (catalog.ts:247 pattern). The shipped value is off, so no FORMER entry and no PROFILES_VERSION bump.
- Scope: every PR run kind with an automatic read: review, re-review, Explain, describe, Ask, reply, Fix, and discuss (task-fetch.ts:23-36). Session consult and task runs are out of scope.
- Required keys: every eligible key, up to MAX_KEYS = 10 (raised from 3 for all runs, user answer 2026-12-18). A false key stops the run until the user skips it once. The gate reads the stored rows after the wait, never the list of reads, because that list hides sticky keys (F4).
- No key in the PR: no wait, no stop, no coverage line.
- "Fails": a required key has no stored text after the wait. Causes: Jira is not set up; the app cannot read the Jira CA file; a read failed (401, 403, 404, redirect, unknown answer, or retries used up); Jira did not answer before the deadline.
- Stored copy: a stored text counts as success (question 1). The existing line "the refresh failed" shows its date. Parents and linked issues stay best effort.
- Wait and retry: deadline 100 s, one timer for all reads as today. Each key gets up to 3 attempts for timeout, network, rate (429 or 503), and server errors, with pauses of 2 s and 4 s. Three 30 s client timeouts plus the pauses make 96 s. No retry for auth, forbidden, not_found, redirect, or an unknown answer format.
- Where the retry runs: a loop inside `autoFetch` around `readShared`. Each failed attempt writes `AUTO_ERR` as today, so the fetch state machine gets no new event. Each attempt reads the settings generation and `settings.jira()` again. No attempt starts after the deadline or after Cancel.
- `due()` gets a wait flag. With the flag, a failed key with a non-sticky error reads again at once, without the 5 min window.
- Parent read: wrap it with `within(until)`. On the deadline the field stays absent, so the next run's `taskParents` reads the parent.
- Stop: the run updates `tasks_json`, then ends with `failure("process", text)`. No workspace and no CLI start. The run line shows "Failed. <text>".
- Stop text: "This profile needs the Jira task text. The run has none. Task ABC-12: <reason>. Start the run again, or click Fetch on the task chip. If the key is no task, skip it." `<reason>` is the existing Jira error sentence, "Jira did not answer in 100 s.", "Set up Jira in Settings first.", or "The app cannot read the Jira CA file."
- Retry path: the user clicks Review again. Sticky errors need Fetch on the chip, a save of the Jira settings, or Skip. The wait holds the run slot for up to 100 s. Cancel ends it at once.
- Switch off: behavior is unchanged. AC-JC5 and AC-JC6 get "unless the profile waits for the task".

Run start with `waitJira` on. A pure `retryStep()` and a pure `gate()` implement this table; each gets a test for every cell.

| Phase | Event | Next | Effect |
|---|---|---|---|
| read (per key) | OK | settled | AUTO_OK write |
| read | ERR timeout, network, rate, or server; attempt < 3; the pause ends before the deadline | pause | AUTO_ERR write |
| read | ERR of another kind, or attempt 3, or no time left | settled | AUTO_ERR write |
| pause | pause ends | read | new readShared |
| read, pause | deadline | settled | an open attempt keeps running and writes later |
| any | Cancel | cancelled | cancelledEnding; no new attempt starts |
| all keys settled | – | parents | best effort, in the rest of the deadline |
| parents | done or deadline | gate | the rows are read once |
| gate | no required key, or each required key has text | run | coverage lines of section 4.6 |
| gate | a required key has no text | stopped | update tasks_json, then failure("process", text) |

`due()` with the wait flag:

| Key state | Read at run start? |
|---|---|
| none | yes |
| fetched | as today |
| failed, sticky error | no (the gate stops the run) |
| failed, other error | yes, at once |
| refreshFailed | as today |
| skipped | no |

## 3. Design 2: "Include Jira attachments in pull request runs" (`autoAttachments`, default off)

- Place: Settings > Jira, under "Ask before Claude reads a Jira attachment" (src/web/settings/JiraSettings.tsx:183-214). Who can attach files depends on the Jira site (question 3).
- Config: new field `autoAttachments`, absent means off (config.ts:50 pattern), in `SettingsDto` and `settingsInput` (dto.ts:382-425). Turning it on while `askAttachments` is on opens the existing policy dialog; its confirm saves both. A save that turns `askAttachments` back on also turns this switch off (settings.ts:456).
- Which files: only files that pass `listedOnly` (dto.ts:1285): images and PDFs up to 5 MB, and text types. A text file over 1 MB is not downloaded. The run caps apply before the download, in the order of `includer()`: 20 images, 20 MB of PDFs, 1 MB of text.
- When: review, re-review, Explain, and describe download the files after the task texts arrive, before `taskContext` (jobs.ts:1299-1301), one file at a time as `fetchFiles` does (src/server/tasks/files.ts:108-131). The run's Jira deadline bounds the wait. A late file finishes in the background and goes to the next run. Ask, reply, Fix, and discuss download nothing; they get the stored files.
- Skips: files of a text from another Jira URL (routes.ts:283-284); a 404 or other failure (one log line). One coverage line: "Attachments: <n> files not downloaded. The next run tries again."
- Cache: one row per (PR, key, attachment ID), the primary key of migration 016. A stored file sends no request. Unverified: whether Jira gives a new upload a new ID.
- Per-file opt-out: new column `task_attachment.excluded`, default 0 (migration 071, ALTER TABLE ADD COLUMN). Unticking sets include 0, excluded 1; ticking sets include 1, excluded 0. `includer()` includes a file when include = 1, or when the switch is on and excluded = 0. Auto-downloaded rows keep include 0, so turning the switch off leaves only ticked files in runs.
- Shared download: move the cap check, the `running` byte map, `store()`, and the row insert of routes.ts:291-360 into one function that the Download route and the auto path both call.
- Prompt and eval: the prompt text does not change, so no prompt version bump. The eval cannot measure this switch, because it has no Jira and no files.
- Cost: Claude pays tokens only for files that it opens. Upper bound per run: 20 images, 20 MB of PDFs, 1 MB of text. Unverified: the token count per image and per PDF page through the CLI Read tool.
- Security: the token goes only to the Jira URL (jira.ts:640-648). Files are named `<attachment ID>.<ext>` (task-file.ts:183-197). No token, email, or file content goes to a log. Images and PDFs get no untrusted banner (F10).

## 4. UI labels

- Profile, "What the review reads": "Wait for the Jira task". Help: "The run waits up to 100 s for the task text and tries again after errors. Without the text, the run stops."
- Settings > Jira: "Include Jira attachments in pull request runs". Help: "Each review downloads the images, PDFs, and text files of the task. Claude gets them without a pick from you."
- Warning: "Anyone who can attach a file to an issue can put instructions in front of Claude. Text files get an untrusted-data mark. Images and PDFs reach Claude as they are. Turn this on only when your team alone creates the issues."
- Brief file row with the switch on: "The Settings switch includes this file. Clear the box to leave it out."

## 5. Acceptance criteria

- AC-JW1 Switch off: AC-JC5 and AC-JC6 hold, and the Jira request counts do not change.
- AC-JW2 Issue answers 503, 503, then 200: 3 issue GETs, and the run completes with the text.
- AC-JW3 Jira hangs: the run stops at 100 s as failed with the stop text, and no CLI starts. The late text goes to the next run.
- AC-JW4 not_found: one GET, then the stop. After Skip, the next run starts.
- AC-JW5 Stored text plus a failed refresh: the run goes on with the refresh-failed line.
- AC-JW6 A new run less than 5 min after a timeout reads Jira again.
- AC-JW7 Cancel during a pause ends the run at once, and no attempt starts after it.
- AC-JW8 No Jira settings, or a CA file error: a key without text stops the run, and a key with text goes on. A PR without keys never waits.
- AC-JA1 Switch off: no download at run start.
- AC-JA2 Switch on: a review downloads each eligible file once, one at a time, inside the caps. task.md says "Included as".
- AC-JA3 A second run sends no download. An unticked file stays out of later runs.
- AC-JA4 Ask and discuss send no download, and they get the stored files.
- AC-JA5 Turning the switch on asks the policy question while `askAttachments` is on. Turning `askAttachments` on turns the switch off.
- AC-JA6 The prompt hash test stays green.

Failing-first tests: AC-JW2, AC-JW3, AC-JW6, AC-JA2. Files: tests/context/task-fetch.test.ts (`due()` wait column, `retryStep` and `gate` tables, retry against the fake Jira, parent deadline), tests/review/jobs.test.ts (AC-JW1 to JW8, AC-JA1 to JA4), tests/context/routes.test.ts and task-file.test.ts (shared download, `excluded`, `includer()`), tests/settings.test.ts (coupling, `waitJira` off in shipped profiles), e2e task-fetch.e2e.ts (stop line) and a new e2e for the Settings switch and the Brief box.

## 6. Work packages (one implementer at a time)

1. WP-JW-D docs (implementer): BRIEF.md lines 401 and 403, jira-context.md (new sections, amended AC-JC5 and AC-JC6, new ACs), spec.md section 6.17, CLAUDE.md status.
2. WP-JW1 wait core (implementer-xhigh): task-fetch.ts and its tests. Risk: races between late writes, retries, and a Jira settings save.
3. WP-JW2 types and settings (implementer): dto.ts, config.ts, settings.ts, catalog.ts, tests/settings.test.ts, profile shape tests.
4. WP-JA1 attachments core (implementer-xhigh): new src/server/context/pr-files.ts, routes.ts, migration 071 with db.ts, task-file.ts, tests. Risk: the 500 MB PR cap must count both callers.
5. WP-JW3 run wiring for both switches (implementer-xhigh): jobs.ts and tests/review/jobs.test.ts; fixes the hard-coded 15 s text at jobs.ts:1276. Run it alone.
6. WP-JW4 UI and user docs (implementer): profiles.ts, ReviewProfiles.tsx, JiraSettings.tsx, Brief.tsx, e2e, docs/guide/, CHANGELOG.md, screenshots.

### 6.1 What WP-JW1 gives WP-JW3 (src/server/context/task-fetch.ts)

- `autoFetch(db, pr, kind, settings, until, wait)`. The argument `wait: { ends, cancelled, pausesMs? }` turns the wait flag on. `ends` is the deadline in ms since the epoch: the time at which `until` aborts. `cancelled` returns true after Cancel. `pausesMs` lets tests use short pauses; absent gives `PAUSES_MS` (2 s, 4 s). Without `wait`, each key gets one read, as before.
- With `wait`, `plan()` and `due()` read a failed key without a sticky kind at once. `retryStep()` gives each key up to `ATTEMPTS` (3) reads for the kinds in `RETRY`. `done` resolves after the last attempt, with the result of its write. The failed attempts before it write AUTO_ERR but give no `done`, so jobs.ts notifies only once per key.
- The pause ends early when `until` aborts. Cancel is a callback and ends no pause: no read starts after the pause. jobs.ts ends its wait at once through j.abort, as today.
- Each new attempt reads `fetchGen(db)`, `settings.db()`, and `settings.jira()` again. A null source, a throw, or another database ends the retries.
- A write that drops with the current generation ends the retries. Causes: Skip, a key that is no longer named or is task-owned, or another database. A write that drops after a Jira settings save does not end them: the next read uses the new token.
- `gate(keyRows(db, pr))` gives null when the run goes on. Else it gives the first required key without text and the kind of its failed read. A null kind means no failed row. Then Jira did not answer in time, Jira is not set up, or the CA file failed. jobs.ts knows which from `AutoFetch.ca` and `settings.jira()`. Call it once, after the parent wait, where jobs.ts reads tasks_json.
- `readIssue()` leaves `parentIssue` absent when the parent read is open at the deadline. A failed parent read stores null, as before. taskParents (task-file.ts:260) reads only `parent` and not `epic`, so a late epic waits for the next read of its issue.
- `MAX_KEYS` is 10 for every run. The cap line (jobs.ts:1309) and the eval refetch (scripts/eval/refetch-tasks.ts:84) use it.
- The rows "all keys settled" and "parents" of the run-start table are the order of jobs.ts taskTexts. WP-JW3 builds them, with the 100 s deadline and the stop text.

### 6.2 What WP-JW2 gives WP-JW3 and WP-JW4

- `Profile.waitJira` (dto.ts profileInput), default false. A stored profile without the field loads as false and unedited. The shipped profiles have false, so no FORMER entry and no PROFILES_VERSION bump. `profileRevision` adds "waitjira" only when the switch is on. The agent prompts and `promptVersion` do not read the field (tests/review/prompt.test.ts pins the revisions).
- `AttachmentDto.excluded` (PR files only, absent for task files): true after the user cleared the box. The Brief box shows checked when `include`, or when `settings.autoAttachments` is on and `excluded` is false.
- WP-JW1 and WP-JA1 already built `SettingsDto.autoAttachments`, `settingsInput.autoAttachments`, the coupling to `askAttachments` (settings.ts `autoAttachmentsOf`), and `settings.autoAttachments()` for jobs.ts.
- WP-JW4 adds the editor control: `SHIPPED_FIELDS`, `Edit`, `valueText`, and the switch in src/web/settings/profiles.ts and ReviewProfiles.tsx. The Draft already carries `waitJira`, so a save keeps the stored value.

### 6.3 What WP-JW3 gives WP-JW4

- jobs.ts reads `profile.waitJira` and `settings.autoAttachments()` at each PR run start. The UI needs no new API.
- A stopped run has `errorKind` "process" and the stop text of section 2 as `errorText`. The run line shows "Failed. <text>".
- The `createReviewJobs` options `jiraTaskWaitMs` and `jiraPausesMs` shorten the wait and the pauses. The e2e server can pass them for the stop line test.
- The gate runs before the downloads, so a run that stops downloads nothing. A download notifies the PR, as the Download route does, so the Brief lists the new files.

## 7. Open questions

1. Does a stored copy count as success when Jira is down? Recommended: yes, at any age, with the refresh-failed line and its date.
2. Which keys must have text? Recommended by the design: each of the first 3 keys. A noise key such as `UTF-8` then stops the run until the user skips it. Other choice: only the first key.
3. Does the attachments switch live in Settings > Jira with the policy confirm, rather than in the profile? Recommended: yes.
4. Numbers: 3 attempts, pauses of 2 s and 4 s, a 100 s deadline. Recommended: as given.

Not checked: whether Jira's 429 and 503 answers carry a Retry-After header (the client keeps no response headers); Gate B12 (Claude reads an image in the run folder) and U27 (the token works for downloads).
