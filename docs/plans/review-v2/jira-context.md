# Jira context before a review

Status: design of 2026-11-18. Approved by the user on 2026-11-18 (section 10). WP-JC-D and WP-JC0 to WP-JC4 are on main. Gate JC-G is done. WP-JC5, WP-JC-E, and WP-JC6 are built. Gate JC-A ran on 2026-12-11 and failed rule 1 by one bug. The user shipped WP-JC5 and WP-JC6 as defaults on 2026-12-11 (section 10). Gate JC-B is open. REVIEW_PROMPT_VERSION does not change. On 2026-12-12 the user added the full read of Duplicate and Cloners issues (section 3.7). On 2026-12-18 the user approved three changes. A run reads up to 10 keys (section 3.2). The profile switch "Wait for the Jira task" waits for the text (section 3.8). A Settings switch adds Jira attachments to PR runs (section 3.9). docs/plans/review-v2/jira-wait-attachments.md holds their design.

## 1. Request and verdict

- Request: "Add auto-fetching of Jira tasks before a review. High-quality code review is our priority."
- Verdict: the app fetches the task text at the start of each PR run. It reads more fields: custom text fields (acceptance criteria), the issue type, versions, components, labels, all issue links, and the parent or epic text. task.md also lists other stored PRs that name the same task.
- The design reuses the Jira client, the task_context row, the Fetch route, and task.md. It adds one table, one state machine, and one fetch module. No agent prompt text changes.
- Two gates decide the ship: Gate JC-G (Jira shapes) before the client change, and Gate JC-A (eval) with Gate JC-B (manual) before the new task.md sections ship. On 2026-12-11 the user shipped the sections and the family default after Gate JC-A, before Gate JC-B (section 10).

## 2. Facts

- Sync matches task keys from the branch, the title, and the description, in this order, at most 50 (src/server/tasks/rules.ts:11-17). writeTasks deletes and inserts all pr_task rows of a PR (rules.ts:200-205). So no state can live in pr_task.
- Each task rule can list allowed project keys (src/shared/dto.ts:103). This is an allow-list that already exists.
- Jira gets a request only on a Fetch click or a settings save today (src/server/context/routes.ts:6, 183-217). BRIEF lines 66, 130, 171, and 214 say "on a click".
- The fetched text is stored once in task_context and never refreshed (migration 013). Every PR run reads the rows as they are (src/server/review/jobs.ts:852, src/server/context/task-file.ts:240-266).
- One issue read is one GET plus up to 5 comment pages, each with a 30 s timeout (src/server/context/jira.ts:17-19, 336-413). The client takes no outside signal.
- The read asks for summary, description, status, attachment, parent, subtasks, and issuelinks (jira.ts:340). It keeps only links to other sub-tasks (jira.ts:201-207, 346). The sub-task code reads that `links` field (src/server/tasks/tasks.ts:2600, 2934; task-file.ts:387).
- The profile switch jiraFamily adds the parent and the sub-tasks to task.md. The run reads each parent with one GET at its start, with no time limit (jobs.ts:850, task-file.ts:188-208). The shipped profiles set it to false (src/server/review/catalog.ts:116, 136). WP-JC6 sets it to true (PROFILES_VERSION 10).
- A Build task with an origin PR reads its issue from task_context of that PR (task-file.ts:281-291). "Read Jira again" writes the same row (tasks.ts:2901-2905).
- The run row stores the fetched tasks at insert time, before steps() runs (jobs.ts:2040, src/server/review/run-rows.ts:167). The run line shows them (src/web/review/tasks.ts:76-83).
- steps() serves every PR run kind: review, re-review, Explain, Ask, reply, Fix, and discuss (jobs.ts:842-1107). The Build-task own review runs elsewhere with its own task.md (src/server/tasks/loop.ts:1890-1910).
- noted() adds app lines to the coverage of every run kind (jobs.ts:1097-1102).
- The intent module already says: "When task.md does not hold them, read them with an issue tool" (catalog.ts:717). The verify rule reads requirements from task.md (catalog.ts:1325).
- A change of the agent prompts fails the hash test until REVIEW_PROMPT_VERSION goes up (tests/review/prompt.test.ts:540). WP-RC3 claims "2.9" (risk-check.md section 9).
- PEER_READS is false until Gates G9 and G12 pass (src/server/review/pr-context.ts:27-30). So a review run lists no live PRs from Bitbucket. related.ts reads live PR lists and runs a git log with a 30 s timeout, for one repository only (src/server/tasks/related.ts:63-143).
- pr_task holds the keys of every stored PR, from all repositories (rules.ts:200; src/server/settings.ts:246-280).
- The run-start reads of pr-context.md use a 15 s deadline (src/server/review/context-files.ts:661, pr-context.ts:139). The codegraph index wait makes Cancel stop a wait through j.abort (jobs.ts:791-804, 1921).
- The eval seeds stored task rows into its own database and never fetches (scripts/eval/run.ts:768-783). label.ts seeds fetched_at 0 (scripts/eval/label.ts:442).
- BRIEF line 171 reads sub-task statuses at most every 5 minutes. This design takes that interval.

## 3. Decisions

### 3.1 When to fetch: at the start of each PR run

| Option | Result |
|---|---|
| At sync, in the background | Rejected. It calls Jira for PRs that nobody reviews. It adds a new kind of background outbound call. |
| At run start | Chosen. A run start is a user click. BRIEF line 171 already allows a parent GET at run start. |
| Both, with a staleness window | Rejected. Sync adds calls and no quality over run start. |
| When the Brief opens | Rejected for now. The detail pane opens PRs while the user browses (question 9). |

- Review, re-review, and Explain refresh text that is older than 5 minutes.
- Ask, reply, Fix, and discuss fetch only keys without text. They are short interactive runs.
- The reads start before the `claude auth status` check. So the wait overlaps with work that the run does anyway.
- One deadline of 15 s covers all Jira reads of a run, the parent reads included. With "Wait for the Jira task" on, the deadline is 100 s (section 3.8).

### 3.2 Which keys: the first 10 eligible keys in pr_task order

- Order: pr_task.ord, so branch keys come first, then title keys, then description keys.
- Eligible: a valid key that is not skipped, has no sticky failure, and no Build task reads from this PR.
- Cap: 10 keys (`MAX_KEYS`, user answer of 2026-12-18; it was 3). Each key gets its own read, in parallel. The other keys without text get one coverage line. Keys with text from a Fetch click still go to the run.
- Noise keys such as `UTF-8` fail once with not_found. not_found is sticky, so the key leaves the eligible list.
- The rule allow-list (dto.ts:103) restricts keys to the user's projects. No new setting.
- Rejected: a Jira project list. GET /rest/api/2/project is deprecated on Cloud, and a 404 gives the same result.

### 3.3 Which fields: one read of all fields with names and schema

- The read becomes `GET /rest/api/2/issue/{key}?fields=*all,-comment,-worklog&expand=renderedFields,names,schema`. Gate JC-G verifies the shape first.
- Custom text fields: each field whose schema.custom is the textarea type and whose value is not empty. The field name labels it. This finds acceptance criteria in any language without a name match.
- Epic link (Data Center): the field whose schema.custom is the epic-link type, with a key value.
- Fixed fields: issue type, labels, components, fix versions.
- Issue links: every link with the link phrase, the key, the summary, the status, the status category, and the issue type. The read gets them in the same answer.
- Parent text: one GET of `parent`, else of the epic key, at each fetch. It is stored in the row, so the eval can replay it. No per-run parent GET for new rows.
- Not read: descriptions of other linked issues, remote links, people fields, and history. Section 3.8 reads the full text of Duplicate and Cloners issues.

Caps (jira.ts CAPS):

| Part | Cap |
|---|---|
| Custom text fields | 10 fields, 5,000 characters each |
| Labels, components, fix versions | 20 each |
| Issue links | 50 |
| Total bytes | 200,000 as today. Summary, description, and custom text fields count first. Comments get the rest. |

### 3.4 Related work: stored PRs from all repositories

- task.md lists other stored PRs whose pr_task keys include a fetched key or its parent or epic key. It is one SQL join with no network call and no regex.
- Each line holds the repository, the PR number, the state, the branches, and the title. It holds no URL: the model cannot open it, and it names the host.
- At most 20 lines. Open first, then merged, then declined. Newest first in each group.
- Rejected for reviews: related.ts. Its live PR lists bypass the PEER_READS gate. Its git log adds up to 30 s per run.
- Rejected for now: the Jira development panel (question 8).

### 3.5 Prompt and profiles

- No prompt text changes. The intent module and the verify rule already read task.md first. REVIEW_PROMPT_VERSION does not change. The hash test proves it.
- jiraFamily is true in the shipped Review and Explain profiles from PROFILES_VERSION 10 (question 4, WP-JC6, user decision of 2026-12-11).
- That package adds "jiraFamily" to the Former Pick, FORMER[9] = { general: { jiraFamily: false }, explain: { jiraFamily: false } }, and true in the new-profile default (src/web/settings/profiles.ts:233). The retired version 4 profiles (catalog.ts v4Profile) keep false, because the retire rule compares every field with its version 4 value.

### 3.6 UI

- The task chips show the fetch state. There is no new panel and no new setting.
- Clear keeps its place and its label. It now also stops automatic reads of that key. A key without text, never fetched or failed, gets Skip, which does the same (WP-JC4).

### 3.7 Duplicate and cloned issues: the full text (user decision of 2026-12-12)

- The user decided on 2026-12-12: read the full text of linked issues whose link type name is "Duplicate" or "Cloners", in both directions. Other link types keep their one line in "### Linked issues".
- The match uses `type.name`, not the link phrases. The Atlassian Data Center docs give "Cloners" as the default name of the clone link type, with the phrases "clones" and "is cloned by". The Cloud docs show the phrases only, so the name "Clones" also matches. Another name gets no full read.
- Each issue gets one GET of summary, description, and status, then the comment pages that hold the newest comments. Only startAt and maxResults page the list. The first page starts at 0. When it does not hold all comments, a second page starts at total minus 10.
- Caps (jira.ts CAPS): at most 3 issues per issue read (`linked`), Duplicate links first, then Cloners links, in link order, each key once. The newest 10 comments (`linkedComments`), oldest first. The description and each comment get the caps of the issue read: 20,000 and 5,000 characters. The render applies the caps again.
- Total cap (`linkedTotal`): the blocks of one task key get at most 60,000 characters in task.md. The cut starts at the last block: its oldest comments, then its description, then the block before it. Each block keeps its head lines and gets the cut line "- The app cut this text at its size limits.".
- PR runs: readIssue reads them beside the parent read, inside the one 15 s deadline of section 3.1. A failed read, or a read that is still open at the deadline, logs one line and leaves that issue out. The task text of the key still goes to the run. A key read that ends after the deadline sends no linked read. Its stored row gets the blocks at the next refresh.
- Build a Jira task: the create and "Read Jira again" read them in the same way, with no deadline. The key preview of the Build form does not read them. Sub-tasks get no such read.
- The row stores them in the optional IssueContext field `linkedFull`. Old rows and eval overlay rows without the field give the same task.md bytes as before.
- task.md: after "### Linked issues", one block per issue: "### Duplicate <KEY>: <summary>" or "### Clone <KEY>: <summary>", then "- Link: <this key> <link phrase> <KEY>", "- Status", "#### Description", and "#### Comments (<n> of <total>)". An image in the text gives its file name only, as in the Parent section. Sub-task sections leave out the blocks.
- Always on. No switch, no REVIEW_PROMPT_VERSION change, and no PROFILES_VERSION change. The change shipped without a paid gate (user decision of 2026-12-12).
- eval:refetch-tasks cuts the comments of these issues at the case head, as it does for the task key.

### 3.8 Wait for the Jira task (profile switch `waitJira`, default off, user answers of 2026-12-18)

- Scope: review, re-review, Explain, describe, Ask, reply, Fix, and discuss. Session consult and task runs are out of scope.
- Required keys: the first 10 valid keys that are not skipped and not task-owned. Sticky keys stay required. A stored text counts, at any age.
- One deadline of 100 s covers all Jira reads of the run. Timeout, network, rate, and server errors give a key up to 3 reads. The pauses are 2 s and 4 s. Other kinds get no second read. No read starts after the deadline or after Cancel.
- `due()` reads a failed key without a sticky kind at once, without the 5 min window (section 4.4).
- A parent read that is open at the deadline leaves `parentIssue` absent, so a later run reads it. This holds with the switch off too.
- After the parent wait, `gate()` reads the stored rows once. A required key without text stops the run as failed, with the stop text of section 4.6. No workspace and no CLI start.
- No key in the PR: no wait, no stop, no line.
- jira-wait-attachments.md section 2 holds the run-start table, the `due()` table, and the WP-JW1 interface (section 6.1).

### 3.9 Jira attachments in PR runs (Settings switch `autoAttachments`, default off, user answer of 2026-12-18)

- Place: Settings > Jira, "Include Jira attachments in pull request runs". Turning it on while `askAttachments` is on asks the policy question first. Turning `askAttachments` on turns this switch off.
- Review, re-review, Explain, and describe download each eligible file of the task texts once. They download one file at a time, inside the run caps and the Jira deadline. Ask, reply, Fix, and discuss download nothing and get the stored files.
- Eligible: images and PDFs up to 5 MB, and text files up to 1 MB. `includer()` gives the order and the caps. A stored file sends no request. A failed download logs one line, and coverage counts the files that the run did not get.
- A cleared box keeps a file out of later runs (column `task_attachment.excluded`). With the switch off, only ticked files go to runs, as before.
- The prompt text does not change. The eval cannot measure the switch.
- jira-wait-attachments.md section 3 holds the design.

## 4. Design

### 4.1 Fetch flow at run start

1. steps() calls `autoFetch(db, pr, kind, jira)` before `check()`. The call never rejects.
2. autoFetch reads pr_task, task_context, task_fetch, and task (origin_pr, key) rows. It picks the keys (section 3.2) and applies `due()` (section 4.4).
3. Each due key gets one shared read: the issue, then the parent or epic and the Duplicate and Cloners issues of section 3.7, in parallel. A map of in-flight reads by key and JIRA_SAVED count keeps one Jira read per key at a time. Runs and the POST route share it. A read after a Jira settings save starts anew (section 4.4).
4. A write follows each read, per (pr, key). The write applies the machine event in one transaction (section 4.4). The write goes to the database of the read start. If settings changed the database, the write drops the result.
5. steps() waits for the reads, at most 15 s from their start (100 s with the wait switch, section 3.8). A new j.abort makes Cancel end the wait at once.
6. steps() updates review_run.tasks_json with the current rows (new SQL `setTasks` in run-rows.ts).
7. The parent wait (taskParents) gets the rest of the same 15 s.
8. task.md is built from the rows as they are now. A later result goes to the next run.
9. noted() adds the lines of section 4.6.

### 4.2 Jira read

- read() in jira.ts sends the new query. The zod schema of the answer adds `names` and `schema` as optional records.
- read() extracts the fields of section 3.3. A missing names or schema gives no custom text fields, logs one line, and does not fail the read.
- `links` keeps its meaning for the sub-task code. The new field `related` holds all links.
- fetchParent stays as is. The PR fetch path calls it after the issue read. A failed parent read stores `parentIssue: null` and logs one line.
- New optional IssueContext fields (src/shared/dto.ts): `type`, `labels`, `components`, `versions`, `texts: {id, name, text}[]`, `epic`, `related: {key, text, summary, status, category, type}[]`, `parentIssue: IssueParent | null`. Old rows parse unchanged.
- The answer of `*all` holds people fields, such as the reporter and the assignee. read() keeps none of them.

### 4.3 Storage and migration

New migration with the next free number at build time. 055 is claimed by PS7b (ps6-ps7-plan.md:19, 42).

- Table `task_fetch(pr, key, state, kind, at)`, PRIMARY KEY (pr, key), WITHOUT ROWID.
- pr references pull_request(id) ON DELETE CASCADE.
- state is 'failed' or 'skipped'. kind is a ContextErrorKind, present only for 'failed'. at is in ms.
- No row: state none or fetched, by the task_context row.
- task_context keeps its shape. The upsert keeps the downloaded attachments (routes.ts:208-211).
- Nothing persists "fetching". A restart needs no recovery.

### 4.4 State machine

House form: an XState v5 machine as a pure transition function in src/server/context/fetch-machine.ts, as in src/server/tasks/machine.ts. writeFetch() in task-fetch.ts is the only writer of task_context and task_fetch rows. The DELETE route of a task's attachments stays as is.

Persisted states:

| State | task_context row | task_fetch row |
|---|---|---|
| none | no | no |
| fetched | yes | no |
| failed | no | failed, kind, at |
| refreshFailed | yes | failed, kind, at |
| skipped | no | skipped, at |

Transitions (blank: the event is ignored, and nothing is written):

| State | AUTO_OK | AUTO_ERR | MANUAL_OK | MANUAL_ERR | CLEAR | JIRA_SAVED |
|---|---|---|---|---|---|---|
| none | fetched | failed | fetched | failed | skipped | none |
| fetched | fetched | refreshFailed | fetched | refreshFailed | skipped | fetched |
| failed | fetched | failed | fetched | failed | skipped | none |
| refreshFailed | fetched | refreshFailed | fetched | refreshFailed | skipped | fetched |
| skipped | | | fetched | failed | | skipped |

- AUTO_OK and AUTO_ERR also need: pr_task names the key, and no task row has (origin_pr, key) = (pr, key). Else the result drops.
- MANUAL_OK and MANUAL_ERR need pr_task to name the key, as today (routes.ts:188, 207).
- AUTO_ERR and MANUAL_ERR also need a read that started after the last JIRA_SAVED of this database. Else the error drops, because the read can have used the old token. Each read carries the JIRA_SAVED count at its start. A read after a save never joins a read from before it. AUTO_OK and MANUAL_OK need no such check.
- CLEAR in none needs pr_task to name the key, so a DELETE of an unknown key writes no row. CLEAR in the other states has no guard. The chip offers Skip for a key without text and Clear text for a key with text. Both send CLEAR.
- The AUTO_* events come from writes after an automatic read. MANUAL_* come from POST /prs/:id/task-context/:key. CLEAR comes from DELETE. JIRA_SAVED comes from a successful PUT /settings/jira.
- Write effects: fetched upserts the text with fetched_at = now and deletes the task_fetch row. failed and refreshFailed upsert the task_fetch row. skipped deletes the text, its attachment rows, and its files, as today, and upserts the task_fetch row. A key without text has no files, so the delete of its folder does nothing. JIRA_SAVED deletes all 'failed' rows.

Start of an automatic read, `due()` (a pure function with its own table test):

| State | Review, re-review, Explain | Ask, reply, Fix, discuss |
|---|---|---|
| none | start | start |
| fetched | start when fetched_at is 5 min old or older | no |
| failed, sticky kind | no | no |
| failed, other kind | start when the failure is 5 min old or older | the same |
| refreshFailed, sticky kind | no | no |
| refreshFailed, other kind | start when the failure is 5 min old or older | no |
| skipped | no | no |

- Sticky kinds: auth, forbidden, not_found, redirect. Other kinds: rate, server, shape, timeout, network.
- With the wait flag (section 3.8), "failed, other kind" starts at once in both columns. Every other row stays as above.
- A key that a Build task reads from this PR never starts an automatic read.
- An error that is not a ContextError counts as kind server. The log gets its name only.

### 4.5 task.md layout

- Each task section keeps its current lines. New lines and sections come only when the row has the new fields. So an old row gives the same bytes as today.
- Order in a task section: the head lines, then "- Type", "- Fix versions", "- Components", "- Labels". Then Description, then one "### <field name>" per custom text field, ordered by field ID. Then "### Linked issues", then Comments, then Attachments. Then the family sections when jiraFamily is on.
- "### Linked issues": one line each, "- <this key> <link phrase> <key>: <summary> (<status>, <type>)".
- After "### Linked issues": the Duplicate and Clone blocks of section 3.7.
- Family: taskParents uses the stored parentIssue. It reads Jira only for a row without that field (old rows). parentIssue null gives no parent section and no read. An issue with an epic and no parent gets "### Epic <KEY>" in place of "### Parent <KEY>".
- The end of task.md: "## Other pull requests that name these tasks", only when the join finds a PR.
- Build tasks use the same renderIssue, so their task.md also gets the new fields (question 5). Sub-task sections leave out "### Linked issues", because their "Link:" lines exist.
- Contract for the obligations step: criteria appear as "### <Jira field name>" under "## Task <KEY>", or in the description.

### 4.6 Coverage lines and log lines

- A failed read of this run, no text: "Task <KEY>: not fetched. <FAILED[kind]>"
- A failed refresh: "Task <KEY>: the run used the text fetched <date>. The refresh failed. <FAILED[kind]>"
- Deadline: "Task <KEY>: Jira did not answer in 15 s. The next run gets the text if it arrives." With the wait switch, the line names 100 s.
- Cap: "Tasks <KEYS>: not fetched. A run fetches at most 10 tasks. Fetch more in the brief."
- Stop (wait switch): "This profile needs the Jira task text. The run has none. Task <KEY>: <reason>. Start the run again, or click Fetch on the task chip. If the key is no task, skip it." The reason is FAILED[kind], "Jira did not answer in 100 s.", "Set up Jira in Settings first.", or "The app cannot read the Jira CA file."
- Attachments (attachments switch): "Attachments: <n> files not downloaded. The next run tries again."
- CA file: "Task text: not fetched. The app cannot read the Jira CA file."
- Parent deadline (jiraFamily on): "Parent <KEY>: not read in time."
- No line for Jira not set up, for skipped keys, or for sticky failures of earlier runs. The chips show them.
- Log: "Review run <id>: task text: <n> fetched, <m> failed, <k> as stored, in <ms> ms." No text, token, or email.

### 4.7 Run kinds

| Run | Automatic read |
|---|---|
| Review, re-review, Explain | yes, with refresh |
| Ask, reply, Fix, discuss | only keys without text |
| Session consult | no (it reads no task.md) |
| Build-task own review and task steps | no (they read the task's own issue) |
| A user review of a task PR | yes, except the key of a task that has this PR as origin |

### 4.8 UI

- GET /prs/:id/task-fetch returns `TaskFetchDto[]`: {key, state, kind, reason, at}. reason is FAILED[kind] or null.
- useTaskChips adds the query ["pr", id, "task-fetch"]. The SSE `changed` refetch covers it. DELETE and the writes broadcast `changed`.
- Chip state text: "fetched 2 min ago" (exists), "fetched 3 days ago, refresh failed", "not fetched: <short reason>", "skipped", "not fetched" (exists). A Hint shows the full reason.
- Short reasons: token rejected, no access, no such issue, Jira redirected, Jira busy, Jira error, unknown answer, timed out, Jira unreachable.
- The full chip in the Brief shows the source, then the state for failed and skipped keys.
- Skip sends CLEAR for a key without text that is not skipped: never fetched or failed. It needs no confirm, because it deletes no text. Clear text sends CLEAR for a key with text, after a confirm. Fetch ends a skip.
- The chip state text wraps on a narrow pane. The key and the buttons do not wrap.

### 4.9 Security

- jira.ts stays the only module that sends requests to Jira. Requests are GET only, to the configured origin, with no redirect.
- ContextError messages hold no token, header, or answer text (src/server/context/source.ts:12-22). The coverage uses the fixed FAILED texts.
- task.md keeps the UNTRUSTED banner. Field names, field values, link summaries, and PR titles are untrusted data.
- No email, token, or people field goes into a row, a log, a DTO, or a prompt.

## 5. Gates and eval

### Gate JC-G: Jira shapes (user, read only)

New checks in `bun run gate:jira`. They print status codes, key names, counts, bytes, and ms only.

| Fact | What it records |
|---|---|
| J5 | The `*all` read with names and schema: HTTP status, bytes, names and schema present, the count of textarea fields with a value, rendered values present, the epic-link field and value shape, and the keys of issuetype, labels, components, and fixVersions. |
| J6 | J2 again on an issue with links (`--links-issue <KEY>`): link entry keys, and the field keys of inwardIssue and outwardIssue (summary, status, statusCategory, issuetype). |
| J7 | Time in ms of the J5 read, one comment page, and one parent read. |

- If names or schema are absent, WP-JC1 reads the field list from GET /rest/api/2/field once per settings and asks for the fields by ID.
- Cloud rows stay UNVERIFIED until part N of smoke-r3.md runs.

### Gate JC-A: eval (user)

- A finder replay cannot show a context change. So the gate runs live finder runs on the local set.
- Data: `scripts/eval/refetch-tasks.ts` (WP-JC-E) reads the case files and fetches the first `MAX_KEYS` keys of each case with the user's Jira, read only. `MAX_KEYS` was 3 for Gate JC-A and is 10 since 2026-12-18. It writes `tasks-overlay.json` beside the set. It drops comments created after the case head commit. It prints counts only.
- Known bias: statuses and descriptions are from today, not from the PR time. The bias favors the candidate. So Gate JC-A proves "not worse" only, and Gate JC-B shows the value.
- Control: stored rows, jiraFamily off. Candidate: `--candidate-tasks-overlay <file> --candidate-jira-family`. Same build, `--effort medium`. The gate runs on the REVIEW_PROMPT_VERSION of that build, against a baseline of the same prompt version and set fingerprint. eval:ab refuses a stored baseline of another prompt version or fingerprint. The set of rules 6 (carried must-finds become extras) has a new fingerprint, so a baseline of an older set does not count. Then eval:label and eval:compare.
- Commands: `bun run eval:refetch-tasks`, then `bun run eval:ab -- --effort medium --candidate-tasks-overlay <set folder>/tasks-overlay.json --candidate-jira-family`. docs/eval/local.md gives the details.
- The overlay applies to a case only when its ID and head match the case. It replaces the text of the keys that it holds. The pr_task rows and the set fingerprint stay.
- run.ts refuses `--tasks-overlay` with `--replay-find`. The result file records the overlay hash in `requested.tasksOverlay`, and `--resume` refuses another overlay.
- Known bias 2: eval:label gives the judge the stored task rows on both sides. `REVIEW_LOOP_EVAL_TASKS_OVERLAY` gives the judge the overlay text instead (docs/eval/local.md). A candidate finding that rests only on overlay text can count as judge fp. This bias works against the candidate, so a pass stays valid.
- run.ts refuses a case run when the harness settings give a Jira source (settings.jira() is not null), so eval runs never call Jira.
- Ship rule, candidate against control, on cases with at least one task key:
  1. Grounded recall: the mean is at least the control mean minus S_R (as in risk-check.md section 7).
  2. Noise follows the noise rule of review-quality-2026.md section 2, decided by the user on 2026-11-21. This gate is a full candidate run. The paired grounded noise delta against the control is at most 10% of the control mean per case. The paired judge fp delta per case run is at most 0.07.
  3. Findings of module intent: gold matches plus judge tp are at least judge fp.
  4. Cost per case rises by 25% or less. Above that, the user decides.
  5. The overlay adds text to at least half of the task cases. Else the result is INFO, and Gate JC-B decides. eval:refetch-tasks prints this count: a case counts when the overlay JSON of its first `MAX_KEYS` keys is longer than their stored JSON.
- If rules 1 to 3 fail, run a second candidate without `--candidate-jira-family`.

#### Gate JC-A result (2026-12-11)

- Candidate: the overlay and jiraFamily on. Control: the natural-r6 baseline. Cost about $106.
- Rule 1 fails by one bug: the candidate found 22 of 60 must-finds, the control 23. S_R is 0. The 90% interval of the delta is -6.1 to +3.4 points.
- Rule 2: the grounded noise passes, 1.5366 for the candidate against 1.5488 for the control. The first judge gave judge fp 0.34 against 0.16, a fail. A fair re-judge gave both arms the fetched Jira text: judge fp per case run is 0.293 for the control and 0.122 for the candidate (delta -0.171, limit 0.07), so rule 2 passes. The re-judge cost $5.58.
- Rule 3: not reported.
- Rule 4 passes: cost per case $2.53 against $2.63.
- Rule 5 passes: the overlay adds text to 58 of 58 task cases.
- Decision: the user shipped WP-JC5 and WP-JC6 as defaults on 2026-12-11, with no switch for the sections. Claude must always know what the task is about, and the eval set cannot show that value. Gate JC-B stays open.

### Gate JC-B: the 5 comparison PRs (user, manual)

- Run a review of each PR with "Parent and sub-tasks" on in the user's profile.
- Record: case (a), the criterion met only in part, as found or asked with the criterion quoted. Record case (b), the closed related ticket, as found, asked, or missed. Record the run-start read time from the log line.
- Pass: case (a) is found or asked with the quote. No requirement finding is discarded as wrong. The read time is at most 2 s on the median PR.
- The full read of Duplicate and Cloners issues (section 3.7) shipped on 2026-12-12 without a paid gate (user decision). Gate JC-B also covers it: record the read time with these reads.

## 6. Acceptance criteria

- AC-JC1. A review of a PR with key K and no text reads K before task.md is built. task.md holds the text of K.
- AC-JC2. Review, re-review, and Explain read again a text that is 5 min old or older. A younger text gets no request.
- AC-JC3. Ask, reply, Fix, and discuss send no Jira request for a key with text.
- AC-JC4. A run reads at most 10 keys in pr_task order, each with its own read. Skipped keys, sticky failures, and task-owned keys do not count.
- AC-JC5. A run waits at most 15 s for Jira, unless the profile waits for the task. Cancel ends the wait at once. A late result is stored for the next run.
- AC-JC6. A failed read never fails a run, unless the profile waits for the task. Coverage gets the lines of section 4.6.
- AC-JC7. Without Jira settings, a run sends no request and adds no line.
- AC-JC8. Clear makes the key skipped. No automatic read changes it. Fetch ends the skip.
- AC-JC9. Sticky failures get no automatic retry until Fetch or a Jira settings save. Other failures retry after 5 min.
- AC-JC10. Two runs and a Fetch of the same key at the same time send one issue read.
- AC-JC11. The run line shows the fetch time of the text that the run used.
- AC-JC12. An automatic read never writes a row that a Build task reads.
- AC-JC13. The read stores the fields of section 3.3 within the caps. `links` keeps only sibling sub-task links.
- AC-JC14. A row without the new fields gives the same task.md bytes as before.
- AC-JC15. task.md lists other stored PRs that name a fetched key or its parent key, at most 20, without URLs.
- AC-JC16. No agent prompt text changes. REVIEW_PROMPT_VERSION stays. The hash test stays green.
- AC-JC17. The chips show the states of section 4.8. No new panel or setting.
- AC-JC18. No token, email, or people field reaches task.md, a log, a row, or a DTO.

Wait for the Jira task (section 3.8):

- AC-JW1. Switch off: AC-JC5 and AC-JC6 hold, and the Jira request counts do not change.
- AC-JW2. The issue answers 503, 503, then 200: 3 issue GETs, and the run completes with the text.
- AC-JW3. Jira hangs: the run stops at 100 s as failed with the stop text, and no CLI starts. The late text goes to the next run.
- AC-JW4. not_found: one GET, then the stop. After Skip, the next run starts.
- AC-JW5. A stored text plus a failed refresh: the run goes on with the refresh-failed line.
- AC-JW6. A new run less than 5 min after a timeout reads Jira again.
- AC-JW7. Cancel during a pause ends the run at once, and no attempt starts after it.
- AC-JW8. No Jira settings, or a CA file error: a key without text stops the run, and a key with text goes on. A PR without keys never waits.

Jira attachments in PR runs (section 3.9):

- AC-JA1. Switch off: no download at run start.
- AC-JA2. Switch on: a review downloads each eligible file once, one at a time, inside the caps. task.md says "Included as".
- AC-JA3. A second run sends no download. An unticked file stays out of later runs.
- AC-JA4. Ask and discuss send no download, and they get the stored files.
- AC-JA5. Turning the switch on asks the policy question while `askAttachments` is on. Turning `askAttachments` on turns the switch off.
- AC-JA6. The prompt hash test stays green.

## 7. Tests

Tests never call a live Jira. Unit tests use tests/support/fake-jira.ts. e2e uses the fake Jira on E2E_JIRA_PORT.

- tests/context/jira.test.ts: field extraction, caps, field-ID order, epic link, all links, no names or schema, people fields absent, sibling-only `links` for scope reads.
- tests/context/fetch-machine.test.ts: every table cell, reachability, no dead end, and a scan that each event has a sender in code.
- tests/context/task-fetch.test.ts: key choice, due() table, deadline with late write, late write after Clear, in-flight sharing, parent stored, JIRA_SAVED, CA file line, no Jira. Section 3.8 adds the due() wait column and every cell of retryStep() and gate(). It also adds the retries against the fake Jira and the parent deadline.
- tests/context/routes.test.ts: DELETE gives skipped, POST ends skipped, POST failure stores failed, GET task-fetch, the request counts of the existing tests.
- tests/context/task-file.test.ts: the byte snapshot of an old row, the new sections, the PR join (self out, cap, order), the stored parent.
- tests/review/jobs.test.ts: run-start read, tasks_json update, coverage lines, Ask without a request, a slow fake Jira with the run start within the limit, Cancel during the wait. Update the reads at lines 1942-1960.
- e2e: a new tests/e2e/task-fetch.e2e.ts for the chip states. WP-JC3 fixes the existing e2e that the automatic read changes.

## 8. Work packages

| # | Package | Tier | Files | Done when | Main risk |
|---|---|---|---|---|---|
| 1 | WP-JC-D: docs | implementer | BRIEF.md (lines 66, 130, 171, 214, 573), docs/plans/review-v2/spec.md (AC-JC1 to AC-JC18), integration-check.md (J5 to J7 NOT RUN), CLAUDE.md status line | The user approved questions 1 to 6. | Wording that disagrees with the code later. |
| 2 | WP-JC0: probe | implementer | scripts/gate/jira.ts, tests/gate/jira.test.ts, tests/support/fake-jira.ts | The dry run passes. `bun run check` is green. | The fake shape differs from the real one. Gate JC-G finds that. |
| 3 | Gate JC-G | user | none | J5 to J7 are recorded. | None. |
| 4 | WP-JC1: client | implementer | src/shared/dto.ts, src/server/context/jira.ts, tests/context/jira.test.ts | AC-JC13, AC-JC18. | dto.ts conflict with WP-RC1. Start after WP-RC1 is committed. |
| 5 | WP-JC2: state and fetch | implementer-xhigh | new src/server/context/fetch-machine.ts, new src/server/context/task-fetch.ts, new migration, src/server/context/routes.ts, new tests/context/fetch-machine.test.ts and task-fetch.test.ts, tests/context/routes.test.ts | AC-JC4, 5, 8, 9, 10, 12 in unit tests. | Races between late writes, Clear, and a database change. |
| 6 | WP-JC3: run wiring | implementer-xhigh | src/server/review/jobs.ts, src/server/review/run-rows.ts, tests/review/jobs.test.ts, the affected tests/e2e/*.e2e.ts | AC-JC1 to 3, 6, 7, 11. `bun run check` and `bun run test:e2e` are green. | jobs.ts conflict. Run after WP-RC1, never at the same time as WP-RC3 or an obligations package. |
| 7 | WP-JC4: UI and user docs | implementer | src/web/review/TaskChips.tsx, src/web/review/tasks.ts, its web test, new tests/e2e/task-fetch.e2e.ts, README.md, CHANGELOG.md, docs/screenshots (`bun run screenshots`), docs/smoke-r3.md | AC-JC17. The screenshots hold no real names. The shadcn and web-design-guidelines skills ran. First ship point. | The chip text gets too long on narrow panes. |
| 8 | WP-JC5: task.md sections | implementer | src/server/context/task-file.ts, tests/context/task-file.test.ts | AC-JC14, AC-JC15. Built. Shipped after Gate JC-A by user decision of 2026-12-11. | More text dilutes the review. The gates measure it. |
| 9 | WP-JC-E: eval | implementer | scripts/eval/run.ts, ab.ts, cases.ts, new scripts/eval/refetch-tasks.ts, tests/eval/*.test.ts, docs/eval/local.md | A fake replay applies the overlay and the flag. The no-Jira check exists. Built before WP-RC3, on the user's request, then merged on top of it. | run.ts conflict. Resolved in the merge. |
| 10 | Gates JC-A and JC-B | user | none | Section 5. Gate JC-A ran on 2026-12-11. Gate JC-B is open. | Overlay bias. JC-B decides the value. |
| 11 | WP-JC6: family on by default | implementer | src/server/config.ts, src/server/review/catalog.ts, src/web/settings/profiles.ts, the profile upgrade tests, BRIEF.md line 454, CHANGELOG.md | An unedited profile upgrades to true. An edited value stays. Second ship point. Built. | catalog.ts conflict. Start after WP-RC3 is committed. |

Order rules:

- WP-JC-D, WP-JC0, WP-JC2, and WP-JC5 do not touch the risk-check files. WP-JC2 and WP-JC5 need the WP-JC1 types.
- The obligations step reads task.md. It must not edit task-file.ts while WP-JC5 runs.

## 9. Invariants

- No pr_task state: writeTasks replaces the rows (rules.ts:200-205).
- `links` keeps its meaning for the sub-task code (tasks.ts:2600, 2934).
- A Build task reads the origin PR row (task-file.ts:281-291). An automatic write never changes it.
- The upsert keeps attachments. Only a delete cascades (routes.ts:208-211, migration 016).
- The prompt hash test guards the prompt bytes (prompt.test.ts:540).
- PEER_READS stays false. No live Bitbucket PR list in reviews (pr-context.ts:27-30).

## 10. Open questions

User decisions:

1. Change BRIEF "on a click" to "automatically at the start of each PR run, and on a click". Recommended: yes.
2. Refresh older than 5 min for review, re-review, and Explain only. Recommended: yes.
3. Cap of 3 keys per run. Recommended: 3. A count of PRs by number of pr_task rows on the user's database confirms it.
4. jiraFamily on in the shipped Review and Explain profiles after Gate JC-A. Recommended: yes.
5. The new fields in Build-task task.md too. Recommended: yes.
6. An off switch for the automatic read. Recommended: no. The Jira setup is the consent, and Clear works per key.
7. A setting for extra criteria fields, such as a checklist app. Recommended: only if Gate JC-G shows criteria outside textarea fields.
8. Cross-repository PRs from the Jira development panel. It is an internal Jira API. Recommended: not now.
9. A read when the Brief opens. Recommended: no.

Unverified:

- U-JC1. Server 9.12 and Cloud v2 accept `fields=*all,-comment,-worklog` with `expand=names,schema` (Gate J5).
- U-JC2. The textarea type key and the epic-link type key (Gate J5).
- U-JC3. issuelinks entries hold summary, status, statusCategory, and issuetype (Gate J6, J2 is open).
- U-JC4. The pull_request table keeps merged and declined PRs long enough for section 3.4.
- U-JC5. The eval harness settings have no Jira. run.ts checks it at each case run (WP-JC-E).
- U-JC6. A field over the 10 MB body cap fails the `*all` read. The narrow read had no such risk. No fallback is planned.

### User answers of 2026-11-18

The user took the recommended answers ("let's do as recommended").

- Question 1: yes. BRIEF says "automatically at the start of each PR run, and on a click".
- Question 2: yes. Review, re-review, and Explain refresh a text that is 5 min old or older.
- Question 3: the cap is 3 keys per run.
- Question 4: yes. jiraFamily becomes true in the shipped Review and Explain profiles after Gate JC-A (WP-JC6). Done on 2026-12-11.
- Question 5: yes. Build-task task.md gets the new fields too.
- Question 6: no off switch. The Jira setup is the consent, and Clear works per key.
- Question 7: a setting for extra criteria fields comes only if Gate JC-G shows criteria outside textarea fields.
- Question 8: not now.
- Question 9: no read when the Brief opens.

### User decision of 2026-12-11

- WP-JC5 and WP-JC6 ship as defaults after Gate JC-A, although rule 1 failed by one bug. Claude must always know what the task is about, and the eval set cannot show that value. Gate JC-B stays open.

### User decision of 2026-12-12

- Read the full text of Duplicate and Cloners issues, in both directions, for every PR run and every Build task step (section 3.7). At most 3 issues, duplicates first. Always on, with no switch and no paid gate.

### User answers of 2026-12-18

- A run reads every key that the PR names, up to a safety cap of 10. The cap was 3 (question 3 of 2026-11-18). This holds for all runs, with or without the wait switch.
- Wait for the Jira task (section 3.8) and Jira attachments in PR runs (section 3.9): jira-wait-attachments.md records the answers.

Gate JC-G run 1 (2026-11-18, Jira Server): the full read returns names and schema, links have summary, status with statusCategory, and issuetype, and the reads take 292 ms. The user's team writes acceptance criteria in the description or in the comments, not in a custom field. Both are read today. So question 7 needs no setting, and the custom text field read stays only for teams that use such a field.

## 11. Out of scope

- Descriptions of linked issues of other link types, remote links, and Jira history. Section 3.7 reads Duplicate and Cloners issues.
- Explain reuses a finished result by its run key, and the key holds no task text (run-rows.ts:226-227).
- A ledger per acceptance criterion.
- Any Jira write.
