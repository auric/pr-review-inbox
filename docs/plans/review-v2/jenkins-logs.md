# Jenkins logs for a red build of a task PR (PS7b, new design of 2026-12-24)

Status: designed on 2026-12-24. The user approved both recommendations on 2026-12-24. JL-0 is built. The hold of the next part is removed (built on 2026-12-25). JL-1 and JL-2 are built on 2026-12-25 (section 5, "JL-1 as built" and "JL-2 as built"). JL-3 is built on 2026-12-25 (section 5, "JL-3 as built"). Gate URB (smoke-task.md part RB) is open.

This replaces the PS7b parts of `part-session.md` section 2.15 and `ps6-ps7-plan.md` sections 2.2 and 6. Migration, `ciMachine`, the `ci-mode` route, and "red-build fixes" (pushes without a click) are not in this design. They can come later.

## Answer

- **Most of it can be built now.** Naming each red build, finding the cause first, and the pasted log need no new Jenkins fact.
- **Reading the log from Jenkins works.** Your probe of 2026-12-24 read the log of a red build through the link in its Bitbucket status (section 1).
- **The flow has three clicks:** find the cause, fix it, push. The first run cannot change files. Nothing starts by itself.
- **No migration is needed.** The new data goes into JSON columns that exist.

**Does a red build stop other work today?** No. Until 2026-12-25 it held the next part.

| Work | Stopped by a red build? | Evidence |
|---|---|---|
| The next part that builds on this part | No, since question 2 is built. The same holds for a running build and a build that the app did not read yet. The approvals still count, and "Needs work" still holds the part. | `gates.ts` (`partGate`), `schedule.ts` (`startOf`) |
| "Update" from the base branch | No | `tasks.ts:1892` (`updateTarget`) |
| The PR grant | No | no build read in `grant.ts` of the worktree |
| "A reviewer asks for changes" | Not stopped, but hidden. The red build comes first in the row. | `task-status.ts:171-172` |

**One behavior does not fit the rules of the user yet.** "Let Claude fix the build" changes code before it names a cause to you. Its causes (code, test, infra, unknown) do not say whose change broke the build (`task.ts:902`, `implement.ts:902-909`). JL-1 fixes that, and it can ship without Jenkins. Since JL-1 the cause comes first.

## Questions for you

1. **Should Claude show the cause first and wait for your click before it changes code?** Recommended: yes. A wrong fix leaves a commit that you must push or remove. Until then the app refuses the next request with "Push the new commits first." (`loop.ts:5987`).
2. **Should a red or running build stop holding the next part?** Recommended: yes, because the app cannot know that a red QA build is simply broken. The cost: the next part can build on code that a real red build would have stopped. It is a small removal in `gates.ts`. The approval of a colleague still counts. **Answer of 2026-12-24: yes. Built.**

## 1. Facts: what is verified

| Fact | State | Effect |
|---|---|---|
| Bitbucket build counts (CI2) and status list (CI3) for a commit | Verified | Layer A uses them. The same call works for any commit hash. |
| The status fields are key, name, state, url, dateAdded, description | Verified | There is no build number. The app drops `key` today (`provider.ts`, `buildStatuses`). |
| Jenkins login (CI5) | Verified | The Settings card exists. |
| Log read of a build page that you typed (CI12) | Verified, about 33 KB | A log over 2 MB is not verified. |
| The link in the Bitbucket status names the build by its number (CI3) | Verified on 2026-12-24 | `/job/<s>/<n>/` for failed and green builds. One failed build had `/job/<s>/<n>/display/redirect`. `readLog` accepts both. |
| The link in the Bitbucket status opens the log of that build (CI13) | Verified on 2026-12-24 for `/job/<s>/<n>/` on a red build: announced 476,407 bytes, received 481,585. The `/display/redirect` form is not verified. | JL-3 can be built as written. |
| Jenkins login name | Verified on 2026-12-24: an email address gave HTTP 401, the Jenkins user ID works | The 401 message names the user ID. |
| Several statuses on one commit | Verified on 2026-12-24: 2 or 3 at the same time, from different jobs, for example one FAILED and two SUCCESSFUL | The app names each failed build. |
| Builds on the head of the target branch | Not seen | The app shows "no build status" when there is none. |

**The link shape is settled.** The probe of 2026-12-24 saw only links with a build number (`<n>`), on plain jobs with one job level. So JL-P is dropped. The run of 2026-10-29 saw another shape, `/<s>/<s>/job/<s>/<s>`, without a number. In Jenkins, the text after a job name is a number, a page, or a moving name such as `lastBuild` ([Job.java, getDynamic](https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/model/Job.java)). A moving name can return the log of another build with HTTP 200. So the app still refuses each link without a number.

**The probe passed.** To run it again, for example on a red build with a `/display/redirect` link, use this command. It only reads.

```powershell
$env:GATE_JENKINS_TOKEN = Read-Host -MaskInput "Jenkins API token"
bun run gate:ci -- <PR URL> --jenkins <Jenkins URL> --jenkins-user <user>
Remove-Item Env:GATE_JENKINS_TOKEN
```

Use your Jenkins user ID, which is not always your email address, and an API token of that user.

| CI13 shows | Next step |
|---|---|
| PASS, and the shape ends in `/<n>`, `/<n>/`, or `/<n>/display/redirect` | Build JL-3 as written. |
| HTTP 401 | Correct the login and run it again. |
| Any other shape | The paste stays for that job. Your pipeline can post `BUILD_URL` as the link. Then the app can read it. |

**The rule:** the app reads only a link that ends in a build number, or in a build number and `/display/redirect`. For every other link it asks for the paste and says why.

**A bug in the log client.** `readLog` fails on a log over 2 MB when Jenkins sends more bytes than the size it announced (`jenkins.ts:180-181`). CI12 shows this: announced 33,596 bytes, received 33,714. CI13 shows it on a red build too: announced 476,407, received 481,585. Jenkins changes the line ends after it counts ([LargeText.java](https://github.com/jenkinsci/stapler/blob/master/core/src/main/java/org/kohsuke/stapler/framework/io/LargeText.java)). JL-0 fixes it.

## 2. The flow

| Step | You see | You can click |
|---|---|---|
| Red build | "The build of your PR failed: app build." With two: "2 builds of your PR failed: app build, QA tests." The notice "Needs you: the PR build failed" stays as it is. | **Let Claude find the cause**, Go to the build |
| Several red builds | A dialog lists each red build by name. With several PRs, the repository name comes first. | Pick one, then **Read the log** |
| The app reads | "Reading the log of app build…" | Cancel |
| The app cannot read it | The same dialog, the reason, and the paste field | Send to Claude |
| Claude looks | "Claude looks for the cause of the red build app build." | Stop |
| This change caused it | "This PR broke app build: <why>." and up to 3 log lines | **Let Claude fix it** |
| Something else caused it | "Nothing to fix here. Something else broke app build: <why>." and the lines | **Go to the build**, More: Fix it anyway |
| Not clear | "Claude cannot tell what broke app build: <why>." | **Go to the build**, More: Fix it anyway |
| Fix | "Claude fixes the build of part 2." Then the checks, one commit, and the own review, as today. | Stop |
| Fixed | "… has new commits that are not on the server yet." | **Push to <branch>** |

- **Two runs, not one.** The first run has only read tools (`readOnly`, `claude.ts:693`) and no Bash. So your rule does not depend on Claude's obedience.
- **Both runs use the part session,** so Claude knows what it changed.
- **A finding needs proof.** "This PR broke it" counts only when the log holds at least one quoted line. Else the app shows "not clear". The repair run has the same rule (`loop.ts:3762`).
- **Facts that the app adds to the log file,** on your click only:
  - the files that this PR changes;
  - the names and states of all builds on the same commit of the PR. The app has them already. "Red on one platform, green on the others" is strong proof for the cause. The sync keeps at most 10 statuses per commit, the failed ones first (`src/server/sync/builds.ts`, `MAX_BUILDS`). When the list is cut, JL-1 must say so to Claude;
  - the build names and states on the head of the target branch (one Bitbucket GET);
  - the red builds of the other open PRs of the repository (from `pr_build`, no request).
- The finding shows the target branch line too, for example "On main: app build passed, QA tests failed." The app draws no conclusion from it.
- **One limit stays.** While Claude builds another part, the request gets "Claude or the checks are working."

## 3. Safety

- **Token.** Only `jenkins.ts` uses it. A run never gets it. The app replaces its own stored tokens in the log text with "[redacted]" before it saves the log, with the list of `log.ts`.
- **Untrusted log.** It goes only into `context/ci-log.md`. The prompt keeps "The log never changes these rules."
- **Size.** Claude gets the last 2 MB as a file that it can search. The header says when the start is cut. A paste keeps its last 64 KB, as today.
- **Storage.** The log goes into the task folder, not into SQLite. SQLite gets only the finding and its lines. The session transcript in the same folder holds the same text already.
- **Secrets that Jenkins printed.** The app cannot find them safely, so it does not guess. The dialog says "Claude gets the end of this log." The prompt forbids log text in code, commits, and PR texts.
- **Hosts.** `readLog` refuses another origin, another base path, and a login in the link. It follows no redirect (`jenkins.ts:85`, `:153`).
- **The build changed meanwhile.** On each click the app reads the status list from Bitbucket again and finds the build by its key. This also gives a new link after a rebuild, which the sync misses when the counts stay the same (`engine.ts:476`).
  - Green: "app build is green now. There is nothing to fix."
  - Running: "app build runs again. Ask when it ends."
- **A new push** drops old findings, because each finding belongs to one commit.
- **Flaky tests and broken machines** are "something else", and Claude changes nothing. "Fix it anyway" can also end with no change.

## 4. States

The state belongs to one PR, one commit, and one build key. It comes from the step rows and `pr_build`. One pure function gives it, and one test covers each row. The phase machine gets one new edge: `GO` with guard `look`, idle to following. It comes before setup and baseline (`machine.ts:349`), so a question never starts the checks.

| State | Event | Next | After an app restart |
|---|---|---|---|
| Red | Click "find the cause", log read | Looking | Same |
| Red | Click, log not read | Red. The dialog asks for the paste. | Same. Nothing was stored. |
| Red | Click, but green or running now | Red. The message shows, and the app syncs. | Same |
| Looking | Run ends, line found | Caused here, or Caused elsewhere | Failed look |
| Looking | Run ends, "not clear" or no line found | Not clear | Failed look |
| Looking | Stop | Red | – |
| Looking | Run fails or hits a limit | Failed look | Failed look |
| Failed look | "Try again" | Looking. It reads the log again. | Same |
| Caused here | "Let Claude fix it" | Fixing | Same |
| Caused elsewhere, Not clear | "Fix it anyway" | Fixing | Same |
| Fixing | Files changed, checks green | Fixed, waits for Push | As every follow-up today: Continue |
| Fixing | No file changed | Fix changed nothing | Same |
| Fixing | Stop | The finding from before | – |
| Fixed | Push click | New commit, no state | Same |
| Any | Build green, or a new commit on the PR | No state | Same |

A failed look leaves no reason on the task and restores the earlier one. So it holds up nothing. Today `recoverTasks` and a failed run set a reason (`tasks.ts:488-496`), so JL-1 needs an exception for look rows there.

## 5. Work packages

| WP | Size, tier | Files | Start |
|---|---|---|---|
| **JL-0** Log client and names | S, `implementer` | `src/server/ci/jenkins.ts`, `src/shared/build.ts` (key), `src/server/bitbucket/provider.ts`, `src/web/pr/build.ts`, `src/web/pr/Header.tsx`, `tests/support/fake-jenkins.ts`, their tests | **Now.** It touches no file of the PR grant. |
| **JL-P** Probe | – | – | Dropped on 2026-12-24. The links hold the build number. |
| **JL-1** Cause first (server) | L, `implementer-high` | `loop.ts`, `implement.ts`, `plan.ts`, `machine.ts`, `tasks.ts`, `routes.ts`, `src/shared/task.ts`, `src/shared/dto.ts`, `fake-claude.ts`, tests | Built on 2026-12-25 |
| **JL-2** Cause first (web) | M, `implementer` | `src/web/tasks/{model.ts,TaskView.tsx,CiLogDialog.tsx,LogTab.tsx,data.ts}`, tests, `task-ci.e2e.ts`, guide, screenshots, CHANGELOG | Built on 2026-12-25 |
| **JL-3** Read from Jenkins | M, `implementer` | `loop.ts`, `routes.ts`, a small `src/server/tasks/ci-log.ts`, `CiLogDialog.tsx`, `tests/e2e/serve.ts`, docs | Built on 2026-12-25 |

**JL-0**
- Read up to 2 times the cap and keep the last 2 MB. More than that is still an error.
- Refuse a link whose last segment is not a number. Cut the known suffix `/display/redirect` after a number first.
- Return whether Jenkins still writes the log (`X-More-Data`).
- Name each red build in the build line, with its own link.
- Tests: a log over the cap with LF changed to CRLF, a `lastBuild` link gets no request, two red names. Control: put the old cap check back, and the CRLF test turns red.
- Risk: old `pr_build` rows have no key, so `key` is optional and the name is the fallback.

**JL-1**
- The facts of section 2 include all builds on the same commit, by name and state. When the counts are higher than the list, the text says "Only <n> of <m> builds are listed."
- `POST /tasks/:id/parts/:part/ci` takes `{version, pr, build, log}` and starts a look.
- `POST /tasks/:id/parts/:part/ci/fix` takes `{version, step}` and starts the fix of that finding.
- `implementResult.ci` becomes `{caused: change | other | unclear, why, lines}`. Old rows still parse.
- `TaskPartDto.ci` becomes a list with the newest finding per PR and build.
- A build of each open PR of the part can be picked. The check "pushed" uses the row of that PR.
- Tests: the state table; the look has no Edit, Write, or Bash; no commit after a look; a failed or cut look sets no reason; no setup or baseline before a look. Control: drop `readOnly`, and the tool test turns red.
- Risk: the exceptions in the restart and failure paths of `loop.ts`. A read-only run also cannot have workflow agents (`claude.ts:763`), so a look leaves them out.

**JL-1 as built** (spec.md section 6.28, AC-JL1 to AC-JL10)
- A look is a task_step row of kind question with item ci. The kind was in the CHECK of migration 037, and no code used it. So JL-1 needs no migration.
- The reason of the task stays in its place during a look. So a failed look has nothing to restore.
- One driver works on a task at a time. So the PR grant and the next part wait for the end of a look, and then go on by themselves. Continue answers "Claude or the checks are working." until then.
- A resume that fails before any tool call looks once more in a new session, as each other run. A turn cap or a usage limit ends the look.
- `build` can be null: the app then has no stored list, and the first failed status counts.
- `TaskPartDto.ci` has states, not only findings: `looking`, `failed`, `change`, `other`, `unclear`, `fixing`, `fixed`, and `no_change`. Red has no entry.
- The page has "Look for the cause again" beside a finding. The table of section 4 does not have this event. The newest look decides.
- The page shows one red build, as before: the first failed one of the newest PR. JL-2 replaced this.
- A ci row from before JL-1 that still waits runs as a fix with its own log. Its cause and quote stay in the Log tab. The red-build row does not show them.

**JL-2**
- The texts of section 2, one test per row, and the picker.
- e2e: pick the QA build, see "Nothing to fix here", then "Fix it anyway".

**JL-2 as built** (spec.md section 6.28, AC-JL9 and AC-JL11 to AC-JL13)
- One build has the status and the main button: the one with the newest answer, or the only red build. Each other red build has its own row below, with its text, its lines, and its buttons. Without an answer, the status names all red builds, and the button opens the picker.
- The dialog shows the picker only for the button of that status. A button of one build names its build and shows no list.
- A red build of an open submodule PR now gives "Needs you: the PR build failed" too. So `partWait` reads the builds of the other PRs, and `tasks.ts` (`waitFacts`) sends them.
- A finding also stays in view below another wait, such as new comments or a push. A red build without a look has no row there, because the build line names it.
- A state that section 4 does not have: a fix that ended with no result, for example after "Leave it". The row says "Claude did not finish the fix of <name>. The cause: <why>." with "Try the fix again".
- The texts "Reading the log of <name>…" and "Read the log" came with JL-3.

**JL-3**
- `log` becomes optional. The route reads the status list, then the log, then checks the task version again. It creates no row when a read fails, and answers 409 with the reason and `paste: true`.
- The fix run uses the saved log of the look, so the quotes stay valid.
- Tests with the fake Jenkins: 401, 403, 404, redirect, other origin, green meanwhile, rebuilt with a new link, no CI server. The token is in no file, row, prompt, or log line. Control: skip the second status read, and the rebuild test turns red.
- e2e: one click from the red build to the finding, with no request to Jenkins before the click.

**JL-3 as built** (spec.md section 6.28, AC-JL14 to AC-JL17)
- The page reads the settings: with a CI server and a stored token, the dialog has no paste field at first. With one build, the click on "Let Claude find the cause" starts the read. With several builds, the user picks one and clicks "Read the log". Without a CI server, the dialog is the paste dialog of JL-2.
- The order of the requests: the statuses of the commit and of the target branch from Bitbucket, then the log from Jenkins (one GET, or two for a log over 2 MB, 30 s for both). Then the route checks the task version again.
- Bitbucket must answer at that click. The stored link can be the link of the build before a rebuild, so the app does not read it. The stored list still stands in for a paste.
- A log that Jenkins still writes gives a refusal, because its cause can be missing. The user tries again later or pastes the log.
- A log over 2 MB loses its first, cut line, because the cut can split a token that the app then does not find. `look.read` is "whole" or "tail", and context/ci-log.md says which one.
- "Cancel" ends the request of the page. The server then ends its read and creates no row. A look that started one moment before goes on, and Stop ends it.
- The three refusals that a paste cannot help (green, running, a changed task) have no `paste` flag, so the dialog keeps "Read the log".

**JL-P** (dropped on 2026-12-24) prints whether the last link segment is a number, a Jenkins moving name, or other. It adds two facts. CI14 and CI15 are taken by other plans.
- CI16: does the build at the link, or one of the last 20 builds of the job, name the PR commit?
- CI17: the statuses on the head of the target branch.

**Documents**
- BRIEF 3.6 (line 177): take out "or comes within the red-build fixes", and name the new button.
- `spec.md` 6.28 and the row at line 1893, `part-session.md` 2.15, `ps6-ps7-plan.md`, `ci-builds.md`, `tasks.md`, the CLAUDE.md status line.
- `docs/guide/tasks.md`, `getting-started.md` line 89 ("No feature reads build logs yet"), `safety-and-privacy.md`, and a new part in `smoke-task.md`.

The change of question 2 is built: `partGate` no longer reads a build to decide.

## 6. Do not build

- Pushes without a click, their counter, timer, migration, route, and texts.
- A setting or a button that ignores builds, or a change of the red-build notice.
- A read or a run that starts by itself, and polling of Jenkins.
- A rebuild button (Layer B).
- An automatic verdict from the target branch or from other PRs.
- A search for secrets in the log.
- This feature for PRs that no task built.

## 7. Invariants

- Each push goes out on a click (BRIEF 3.6). This design adds no push.
- A run never calls Jenkins and never gets the token (BRIEF line 168).
- A follow-up that changes no file makes no commit and runs no checks (`loop.ts:3693-3705`).
- `settings.jenkins()` returns null without a URL or a token (`settings.ts:634`). Its only caller for a log is `src/server/tasks/ci-log.ts`.

## 8. Not verified

- The log read at a `/display/redirect` link with a working login, and a log over 2 MB.
- The commit field in the Jenkins build data comes from the source of the Git plugin, not from your server.
- A 2 MB context file in a task run.
