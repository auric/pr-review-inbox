# Fix setup and checks in the part repo

Status: design of 2026-12-04. WP-FS1 is built, with the CI removal of WP-FS3 folded in. WP-FS2 is built. WP-FS4 is built. Sections 5.5 and 5.6 list where it differs. WP-FS5 is built. Section 5.7 lists where it differs. It follows the user decision of 2026-12-04. The fix lives in the app, never in the user's project. The project must build in the part repo as it builds in a normal clone. Work packages are in section 12. The user decided Q1 to Q4 on 2026-12-04; section 14 holds the decisions.

## 0. Summary

- A. The part repo gets a `.git` folder. The app replaces the `.git` file of each task worktree with a link (a junction on Windows, a symbolic link elsewhere) to the worktree's git folder. App git, push, update, and reset stay as they are. Parts in progress move to the new layout in place when they next open.
- Hooks. A hook that a project writes never runs on app commits. Each part gets its own hooks folder. A hook that Claude writes, directly or through its own Bash build, goes away after its step. After an app restart, the recovery empties the hooks folders of each part whose Claude step the restart cut. The old shared `no-hooks` folder goes away.
- B. A tracked file that a setup or check command rewrites, such as a build stamp header, stays out of the commit. The app records which paths each app-run command changes. Claude owns a path only through its Write or Edit tool.
- C (fallback). "Let Claude find a fix" starts a read-only Claude run. The run names a cause, or it proposes a command change. A proposed command never runs before the user clicks Approve. Only the user starts it, with a button (Q3).
- CI (Q1, decided). The app no longer sets `CI=1` for app-run commands. There is no switch and no migration. WP-FS1 holds this change. In the reported project, CI mode reads its own variable, not `CI`, so `CI=1` did not turn it on there.

## 1. Today

This section describes the code before WP-FS1. Sections 1.6 and 1.7 changed with WP-FS1.

### 1.1 Setup failure

- When: at the first GO of a part, before the baseline and before any Claude run. The setup guard holds when the setup mark is missing or its hash differs (loop.ts:2576, machine.ts:254).
- Red: the reason is `red/setup`, "Needs you: the setup commands of part N failed. See why." (loop.ts:2520-2526). A command that hit its time limit gives `red/setup_time` (loop.ts:2512-2519). A failed setup writes no mark (loop.ts:2501, 2528).
- State: the task stays `implementing` and the part stays `implementing`. task.blocked_json holds the reason (loop.ts:920-935). The phase goes setup, then WAIT, then idle (machine.ts:265, loop.ts:2620).
- User sees: the status text. The main button is Continue, or "Change the time limit" for a timed-out setup (web/tasks/model.ts:1060, shared/task.ts:508-509). More holds See why and Stop. The Log tab shows the check row (item setup) with argv, exit code, and output tail.
- Retry: nothing runs by itself. Continue calls goOnReason with a reset (loop.ts:4037, 3568-3579). The next GO runs setup again, because no mark exists.
- Continue input: only the commands as stored now (loop.ts:2503). Claude never sees a setup failure. A "Tell Claude" message cannot help either: GO checks the setup guard before the follow guard (machine.ts:253-256).

### 1.2 Check failure after a build run

- After RUN_DONE, the gate runs greenOrFix (loop.ts:1871-1941).
- A command that did not start gives `red/check_env` with no fix run (envStop, loop.ts:1856-1865; checks.ts:78). A command that hit its time limit gives `red/check_time` with no fix run (2026-12-13).
- When every failed command also failed on the part base with the same argv, the reason is `question/red_before`. It comes once per item after the restart mark (loop.ts:1889-1898, 705-706).
- Otherwise up to "Test-fix tries" fix runs start (default 3, shared/task.ts:96). Each gets context/failure.md: the failed commands, exit code, time, argv, base mark, and output tails, 32 KB in total (loop.ts:425-443, shared/task.ts:239-240).
- A fix run that returns `checkCause: env` with a quote found in the output gives `red/check_env`. A quote that the output does not hold adds a Log note, and the tries go on (loop.ts:1916-1927).
- A fix run that changes no file gives `question/no_change` (loop.ts:1928-1936). When the tries run out, the reason is `red/checks` (loop.ts:1899-1907).
- Continue runs greenOrFix again with a new local try count. On `red/check_env` and `red/check_time`, it runs the checks again with no fix run (shared/task.ts:506-507). Red checks then give `red/checks` (2026-12-13).

### 1.3 Check failure before any code change (base is red)

- The baseline runs once per part, before the first Claude run (loop.ts:2577, 2605-2607). Its row has kind check and item base. A red result is no reason.
- The build run gets context/baseline.md with the red commands (loop.ts:1217-1226), and the prompt says not to fix them.
- After the build run, the gate is red. When every failure is old, the reason is `question/red_before`, whose text says "Continue lets Claude try to fix it."
- The fix prompt contradicts that text: "Do not try to fix that command. Fix only the new failures." (implement.ts:755). So Continue mostly ends in `question/no_change`, or in `red/check_env` when Claude reports env.

### 1.4 Where the commands come from and how they run

- Store: `repo_task_settings.commands_json`, per repository of the main repo (tasks.ts:683-709). Each command has an id, a name, a kind (setup, build, test, or lint), an argv list, and a time limit. There is no shell form and no env field (shared/task.ts:567-579).
- Writers:
  - The plan approval: the spec run proposes commands, and the user ticks, edits, or adds them. The first approval needs the warning (tasks.ts:2659-2741, Q.approve 612-615).
  - Settings > Commands: PUT /api/repos/:project/:repo/task-settings (routes.ts:652, saveRepoSettings tasks.ts:719-766).
  - No other code writes the store. runChecks reads only the stored list, never a caller's list (checks.ts:220-234).
- Run (app-run, outside Claude's sandbox):
  - runChecks refuses without the warning or outside a task folder (checks.ts:226-228).
  - Bun.spawn gets the argv list. Windows .cmd and .bat files are refused (checks.ts:44-67).
  - cwd is repo/ of the part (checks.ts:261).
  - env is the scrubbed child env with GIT_* and SSH_ASKPASS removed, plus `CI=1` (checks.ts:29-42). HOME is a temp folder while "Isolate home" is on, which is the default (checks.ts:231, tasks.ts:697).
  - Each command has a timeout and a process-tree kill. The app keeps a 64 KB output tail.
- Claude-run: implement, fix, and instruct steps get Bash in the repository's mode (loop.ts:748, capabilities.ts:33-46). "Claude may run the approved checks" turns build, test, and lint into patterns, but never setup (shell.ts:207-229, 219). Bash uses the real HOME and no CI variable, and git there only loses its credential helper (shell.ts:236-262).

### 1.5 The two reported faults, traced

- Fault 1: the build's configure step writes a formatter pre-commit hook into `<repo>/.git/hooks`. In a task worktree, `.git` is a file (worktree.ts:318), so the step fails on the base and after the build. The path was 1.3: red_before, then a fix run told not to fix that command, then env. Claude's workaround (a project build switch, tried through a wrapper script in ./scratch) had no way to reach the stored commands.
- Fault 2: commitStep runs `git add -u` (worktree.ts:744). So every tracked change goes into the commit, including a header that the build or Claude's Bash build rewrote. README.md:232 says "A commit holds only the files that Claude changed or wrote". That holds only for new files (claimedFiles, implement.ts:1038-1049).

### 1.6 The hooks folder

- App commits never run a hook. gitEnv puts `core.hooksPath` at a path under the empty config file through GIT_CONFIG_COUNT, and that wins over config files (git.ts:107-123). Commits also pass `--no-verify` (worktree.ts:721-725).
- The worktree config names a real folder, `<dataDir>/git/no-hooks` (worktree.ts:290-291, 324; git.ts:23-27). Every part of every repository shares it.
- App-run commands drop GIT_* (checks.ts:31-33), and Claude's Bash git overrides only the credential helper (shell.ts:242-248). So `git rev-parse --git-path hooks` names that shared folder for both.
- Answer: yes, the app must guard it. A hook written there persists across tasks. It runs for every git call that is not the app's own: a test that commits, or Claude's `bash -c 'git ...'`. Section 3.3 removes the shared folder.

### 1.7 CI=1

- checkEnv sets `CI=1` for every setup, build, test, and lint command (checks.ts:35, BRIEF 3.5:159). A normal clone has no such variable.
- In the reported project, CI mode turns on signing and uploads, but it reads its own variable, not `CI` (investigation of 2026-12-04). So `CI=1` does not turn it on there. Other projects can differ.
- Decision Q1 (2026-12-04): remove `CI=1`. WP-FS1 removed it from checkEnv, with no switch and no migration. childEnv still passes a `CI` variable that the app process itself has, as a shell passes it to a normal clone.

## 2. Rules for this design

- R1. Nothing in this design edits the user's project to suit the app (user decision of 2026-12-04).
- R2. A command that Claude proposes runs only after the user clicks Approve, and Approve shows the exact argv. BRIEF 3.5 and 3.6 stay in force.
- R3. App git never runs a hook. No hook folder is shared by two parts. A hook that Claude writes never runs.
- R4. A commit holds Claude's Write and Edit changes, the files that the app writes, deletes, and gitlinks. It holds no tracked change that only an app-run command made.

## 3. A. A `.git` folder in the part repo

### 3.1 Options

| Option | How | Impact | Verdict |
|---|---|---|---|
| 1. A clone per part (`git clone --shared` from the cache) | `.git` is a real folder with its own config, refs, index, and hooks. | App git would read a config that Claude's Edit can write. Today app git reads only the git folder in the cache (worktree.ts:190-199). gitstate must cover the clone's config, refs, packed-refs, info, hooks, and alternates. Commits must be fetched back into the cache before push, preflight, stack, and update. A cache gc can drop objects that the clone borrows (unverified). Migration needs a fresh checkout and a full rebuild. | Fallback only |
| 2. Move the git folder of the worktree to `<repo>/.git` | A folder with `commondir`, HEAD, and index. | `<cache>/worktrees/<name>` goes away. `git worktree list` and prune no longer know the worktree, and gc no longer counts its HEAD and index (unverified). adminOf breaks (worktree.ts:224-234). | Rejected |
| 3. A link `<repo>/.git` to the git folder (junction on Windows, symbolic link elsewhere) | Project tools see a folder with HEAD, index, and commondir. The git folder also gets an empty objects folder, so tools such as GitPython accept the `.git` junction. Git ignores this folder. | App git is unchanged, because it passes `--git-dir=<admin>` and never reads repo/.git (worktree.ts:190-199). adminOf is unchanged, because the gitdir file still names `<repo>/.git`. gitstate already restores the git folder files (gitstate.ts:15, 88-101). Disk use is unchanged. Migration happens in place on open. | Recommended |
| 4. Point project tools at the git folder with GIT_DIR in the env | Only the env changes. | A build that uses the literal path `<repo>/.git/hooks` still fails. | Rejected |

### 3.2 Recommended: the link

- openWorktree, after `git worktree add` (worktree.ts:318-325):
  - Write `commondir` in the git folder as an absolute path to the cache. Windows resolves `..` by text, so the relative `../..` that git writes would point into the part folder through a junction (unverified, gate G-FS1).
  - Set `core.hooksPath` in config.worktree to `<admin>/hooks`. Then `.git/hooks` and `git rev-parse --git-path hooks` name the same per-part folder, as in a normal clone.
  - Replace the `.git` file with the link.
- gitLinkOk accepts only a link whose target is the git folder (worktree.ts:237-244). restoreGitLink removes what is there without following a link, then writes the link (worktree.ts:246-256). It already removes a link without a walk.
- gitstate stores the link target text, not file bytes, and its restore writes the link again (gitstate.ts:37-40, 88-101). The restart snapshot in cut_json hashes the same target text.
- These places need the link form too: pathRules (the `.git` problem, implement.ts:300), restorePaths (worktree.ts:491), and resetWorktree (worktree.ts:473).
- Unchanged: push from the cache (BRIEF 3.6:179), update from base (wtGit, update.ts:148-241), reset, the cache config check (git.ts:170-171 reads the cache, not the git folder), and the submodule and added-repo worktrees. They all get the same link, through one code path.
- Cleanup: removeWorktree removes the part folder, then prunes (worktree.ts:501-504). The rm must remove the link and keep its target (gate G-FS1 item 6).
- As built: gitstate reads the link as "link <target>", a file as its raw bytes, and a folder as its tree. The raw bytes keep the restart snapshot of a part in the older layout comparable. pathRules also accepts the gitdir file of the older layout, because keepCut checks a cut run before openWorktree moves the part. In a live step, checkGit has already put back the link of the snapshot.
- Known gap against a normal clone: the refs and the config live in the cache. A script that reads `.git/refs/heads/<branch>` or `.git/config` as a file finds nothing. A normal clone after a gc has packed refs too, so robust scripts do not do that.

### 3.3 Hooks

- Per part: `core.hooksPath=<admin>/hooks`. The app creates that folder, because a worktree git folder has none. A hook that a project writes lands there, and the folder goes away with the worktree.
- App git: no change. The env path under a file always wins (git.ts:121).
- Claude's Bash: shellEnv adds `core.hooksPath=<path under the empty config file>` as a second GIT_CONFIG key (shell.ts:242-248). So Claude's Bash git never runs a hook.
- Claude steps: after each Claude step, the app restores `<admin>/hooks` to its state before the step. This is no stop and no denied path; the Log gets one note when the app removed a file. So a hook that Claude writes, directly or through its own Bash build, never runs outside the sandbox. The next app-run setup or build installs the project's hook again.
- App-run commands: no override. A hook that an approved setup or check command installed runs for their git, as in a normal clone, for example in a test that commits.
- The old shared folder: on the first open, the app logs the names of any files in `<dataDir>/git/no-hooks`, removes the folder, and writes an empty file at that path. An old worktree config that still names it then finds no hooks. Each open also rewrites the value in config.worktree.
- As built: the open writes the worktree config only when the link is wrong or config.worktree is missing. The link comes last, so a right link means that an earlier open wrote the config. A Claude step cannot keep a change of config.worktree, because gitstate puts it back. This saves one git spawn per open (AC-B299 hit its 15 s wait under load).
- As built: the restore compares each entry of the folder. A new entry goes, without a walk into a link. A changed or deleted file comes back with its mode, and an unchanged file stays as it is. A failed restore stops the task, as a failed git state restore does.
- As built: the restore runs in startStep (implement.ts), right after checkGit. startStep is the only caller of snapGit and checkGit. Every Claude step in a part repo starts there: tests, implement, fix, instruct, and resolve. The repair run of WP-FS4 must start there too. The spec, interview, and plan check runs use a sanitized snapshot. The critic and own review runs get only read tools (claude.ts prepare). So they need no restore.
- After an app restart: a Claude step that the restart cut got no restore after it. So recoverTasks empties the hooks folder of each worktree of its part (clearCutHooks, implement.ts). It finds the main, submodule, and added worktrees through the gitdir files of the cache entries (worktreesUnder, worktree.ts). It needs no state from before the step, and it covers resolve steps too. recoverTasks runs at the first database open (jobs.ts open, review.start at the app start), so no app-run command runs before it. The step notes get one note with the removed paths. Hooks from an approved setup are then missing until a setup or build command installs them again, as before WP-FS1.

### 3.4 Hidden project files (Q4: they stay hidden)

- Sparse checkout hides `.gitmodules`, `.githooks/`, and `.husky/` (worktree.ts:22-35). A build that copies a hook source from there, or that reads `.gitmodules`, fails as fault 1 did.
- Decision Q4 (2026-12-04): no. SPARSE does not change. The rest of this section records the option that the user declined.
- If the user agrees, remove those three patterns. Edits stay denied, because sparseHidden has its own list (implement.ts:110-124), and so does the edit rule (spec.md:1411). App git runs no hook.
- `.claude/`, `.mcp.json`, CLAUDE.md, CLAUDE.local.md, AGENTS.md, and `.codegraph/` stay hidden. They steer Claude Code itself.

### 3.5 Migration and both layouts

- Old part with a `.git` file: openWorktree finds the worktree (worktree.ts:302-305). gitLinkOk fails, so restoreGitLink writes the link. No checkout changes, and ignored build outputs stay.
- The setup mark stays in the git folder. A setup that failed before runs again by its own rule. Continue on an old `red/check_env` or `red_before` runs the checks with the new layout.

### 3.6 Gate G-FS1 (first tests of WP-FS1, on the host's git and Bun)

1. `git -C <repo> rev-parse HEAD` through the link gives the branch head, with the absolute commondir.
2. `git -C <repo> status` and `git -C <repo> describe --always --dirty` work.
3. `git -C <repo> rev-parse --git-path hooks` names `<admin>/hooks`.
4. A hook in `<repo>/.git/hooks` does not run on an app commit, nor on a Bash git commit with the shellEnv env.
5. `git --git-dir=<cache> worktree list` shows the entry, and `worktree prune` keeps it.
6. removeWorktree removes the link and keeps the target's files until the prune.
7. gitstate restores a link that a step replaced with a file or a folder.
8. A plain copy of a file to `<repo>/.git/hooks/pre-commit` succeeds, as the reported configure step does it.
9. The same write from a Claude step: pathRules and the git state check do not stop the step, and after the step the app removes the file with one Log note. The real Claude Code sandbox may refuse a write through the link to a target outside the part folder. A fake claude cannot show that, so the implementer reads the sandbox rules and reports. If the sandbox refuses it, the alternative is the reverse link: a real `<repo>/.git` folder that holds the worktree git files, and `<cache>/worktrees/<name>` as a junction to it.

If items 1, 5, 6, or 8 fail, the package stops and reports. Option 1 then needs a new user decision.

Results (2026-12-05, Windows 11, git 2.56.0.windows.1, Bun 1.4.4): items 1 to 8 pass. Item 9 is an open manual gate. A Linux run is still open.

- Items 1 to 5 and 8: plain `git -C <repo>` with the env of an app-run command. As a control, a hook that a plain copy put into `<repo>/.git/hooks` runs for a commit with that env. It does not run for an app commit, nor for a commit with the shellEnv env.
- Item 6: the delete of the part folder leaves HEAD, index, commondir, gitdir, config.worktree, and hooks in the git folder. The prune then removes the entry, and the branch stays.
- Item 7: a file or a folder in place of the link is the item `repo/.git`, and the link comes back.
- Item 9: OPEN, a manual gate with the real CLI. The user runs it. In each shell mode (allowlist, Most commands, Unrestricted), a step tries an Edit of `repo/.git/hooks/x` and a Bash `>` redirect to it. Record for each try: refused or written, and the refusal text. Two facts stay unverified until then. First, does the CLI follow the junction, so that a path inside the part folder by text counts as outside? Second, does the CLI have its own rule for paths under `.git/`? No gate wrote there before, because `.git` was a file.
- Item 9, what the app side shows now. The fake claude test passes: a Bash build that writes `repo/.git/hooks` gives no path problem and no git state item. The hooks folder goes back with one note. The app sets no Claude Code sandbox: shell.json has no `sandbox` key. `--restricted` confines only Edit and Write (integration-check.md U72, U83). Allow and deny rules match the command text only (shell.md V4). So a build that Claude starts writes through the link. A direct `>` redirect outside the working folders is refused in allowlist mode and runs in the other modes (V19, SU9). Nothing read so far shows a refusal, so the reverse link is not built.

## 4. B. Changes that commands make

### 4.1 Telling a command change from a Claude change

- App-run commands: the `checks()` wrapper (loop.ts:1589-1621) takes the snapshot of loop.ts:407-421 (the changed tracked paths with a content hash) before and after each check step: setup, baseline, gate, and Run the checks again. `made` holds the tracked paths that are new in git status after the step, or whose hash changed. The check step stores it as `StepDetail.made`.
  - As built: `made` holds files and deletes only. A folder, a link, and a gitlink never count. Else a check that changes a file in an edit submodule puts its gitlink path into the set. A later commit of that submodule then loses its new pointer. Paths are from the main repository root, as `dirty()` gives them. A `written` path counts after `repo/` goes, with the case fold of pathRules.
- Claude: a Write or Edit target of a Claude step (StepDetail.written, implement.ts:1458) is Claude's change. Nothing else counts as Claude's.
- The command-made set of a part: the paths in the `made` of any check row after the restart mark, less every path in the `written` of any Claude row after the restart mark. Keep only the paths that are dirty now. A path that Claude wrote since the restart mark always goes into the commit, even when a later check rewrote it.
- As built (round 2): `made` holds only the paths that were clean before the step. A path that was dirty before can hold Claude's work, such as a lock file of a package install in Bash. A check that rewrites it then keeps it in the commit. The rule fails toward the commit, never toward a drop.
- Claude's own Bash builds: the app sees no command boundaries inside a Claude step, only `written`. The baseline runs the build on a clean tree before the first Claude step, so it records a build stamp before Claude's first Bash build. A path in the set stays command-made even when Claude's Bash rewrites it later. A tracked change that neither a Write or Edit nor a snapshot explains (for example `sed -i`, or a code generator) still goes into the commit, as today.
- New untracked files (WP-FS6, 2026-12-13): a check step that is not setup also stores `StepDetail.madeNew`. It holds the untracked paths of every worktree that git status did not list before the commands. Paths are from the main repository root, with no file type filter. The setup mark keeps the new files of setup (section 4.2).
- `madeSet` with the untracked flag adds `madeNew` of the same check rows. The `written` filter then also reads the run_event rows of the Claude runs after the restart mark. It takes each Write and Edit call in any state. A run that an app restart cut and whose check failed stores no `written` (keepCut). A call with no result can still have written its file. So a check file that Claude edited in such a run stays Claude's work. The commits use the set without the flag, so `keepOut` and its note do not change.

### 4.2 Effects

- Commit: commitTask passes the set as `keepOut`. commitStep unstages those paths after `git add -u` (worktree.ts:744). The commit row gets "Not committed: N files that your setup or check commands changed (path, ...)".
- Views: setupFiles(c) (loop.ts:1117), clean() (loop.ts:1623-1627), gateDone (loop.ts:1635-1643), dirtyBefore (loop.ts:1256-1257), and continue.md (loop.ts:1161) treat the set as app files. The fix-run snapshot (loop.ts:1265, 1333) leaves them out.
- Restore: none (decision Q2). The files stay as the command left them, so no data is lost and setup state stays. Update from base already saves a patch and resets first (loop.ts:3150). A reset restores everything.
- Setup: the setup mark gains `changed`, the tracked paths that a green setup changed. resetWorktree drops the mark when `changed` is not empty, so setup runs again after a reset (worktree.ts:462-476).
- Setup files (2026-12-13): the `files` of the mark are the new untracked files of each setup run, such as `.venv/` and a pip cache. A setup that runs again finds the files of the run before it in git status at its start, so the new mark keeps each file of the old mark that is still untracked. A setup that changes its list, a "Run setup again", and the undo of an ignored file (dropSetupMark) keep the files in a mark with no hash, so setup runs again and the files stay app files. A failed or stopped setup also writes a mark with no hash and the files that it made. resetWorktree removes the mark, because `git clean -ffd` removed those files. continue-diff.md and continue.md leave the files out. The commit leaves them out, also a file of the mark that a Claude Write or Edit changed. The commit row names such a file in "Not committed: N files that your setup or check commands changed". Untracked files of a check command never go into a commit, because the commit takes only the new files that a Claude step wrote (spec.md section 6.7, Commit).
- Setup files of an earlier run (2026-12-14): an earlier setup run that the app cut, or a mark from before this rule, can leave setup files that no mark names. Before the first Claude step of the part, a setup run adds each untracked path that it finds at its start and that is still there at its end. The command-made set and the plan files stay out. After a Claude step, such a path can be Claude's work, and the records can miss it (BASH_FILES_MAX, a cut run). So the mark leaves it out. The mark has `complete`: true when its `files` names each untracked path that a setup run can have made. resetWorktree reads an empty `files` that is not complete as a mark without files: the mark goes when the clean removed any path.
- Check stops (2026-12-14): the reasons of CHECK_STOPS (red/checks, red/check_env, red/check_time, red/update, question/red_before) offer "Run the checks again" (resume option `checks`). The checks run with the rerun mark, so no fix run starts. When the check row of such a reason has a command whose relative `argv[0]` was not found (checks.ts program, "Not found: <path>"), the stop also offers "Run setup again" with a detail line. setupAgainOf accepts that reason, drops the setup mark, and sets the rerun mark. Both rules read the stored check row, so a stop from before this rule gets the buttons too.
- Limits:
  - A path that Claude wrote and a command then rewrote goes in with the command's bytes.
  - A stamp that Claude's Bash build writes before the first check that sees it clean goes into the commit, as before WP-FS2. This happens with a red or missing baseline, for example after the restart mark.
  - A command that rewrites a denied path or a path of a read-only submodule still blocks the commit. This is not a regression: before WP-FS2 the commit took that path and the path check refused it too.
- As built (WP-FS2):
  - commitStep passes the kept paths to matchEol as `skip`, so the line end match does not change a kept file on disk (Q2).
  - The `large_repos` stop of a large build ignores the paths of the set in a submodule.
  - The path check before the commit still judges a kept path. The file stays on disk for the next Claude step. So a command that rewrites a denied path, such as `.gitmodules`, still blocks the commit with `denied_path`.
  - The fix-run compare computes the set after the run. So a Write or Edit of a kept path counts as a change of the fix run.
  - The line end repair (matchBase) counts the set as clean. It skips the set in matchEol and in its commit, so it runs with a dirty stamp.
  - The pointer after a submodule merge (pointer.ts) counts the set as clean. Its commit takes only the gitlink of the index.
  - The patch of a reset (undo) leaves the set out. When only the set is dirty, the reset still runs, because an update and a plan change need the last commit, but the step gets no patch mark. continue-diff.md drops the sections of the set from a saved patch (dropFiles).
  - The update from the base runs setup before its checks. Its reset can drop the setup mark. A red setup there keeps the update with the red/setup reason, as red checks keep it. The update row can then sit beside the setup row (part-session.md invariant 8).
  - `written` targets go through mainPath: the stream keeps a target in the part folder relative, also as ./repo/x (Gate B17 shape), and any other target as written. mainPath resolves each form from the part folder, so an added repository gets its ../ path.
  - SetupMark.changed is optional. A mark from before WP-FS2 has none and keeps the old reset rule.
  - SetupMark.changed holds the dirty paths in `made` of every setup row after the restart mark, not only of the newest row. "Run setup again" without a reset can write the same bytes. Its own `made` is then empty, but a reset still restores the path.
  - No machine changes: no state, event, or guard is new (section 6). Only two facts change. The checks guard (gateDone) ignores the set. A reset that drops the setup mark makes the setup guard hold.
- As built (WP-FS6, 2026-12-13): implement.ts appFileSet gives the app files of a part. These are the setup mark files and the untracked set of section 4.1.
  - continue.md, the live continue-diff.md, dirtyBefore, gateDone, and the repair step.md leave the app files out.
  - The choice between the live diff and the reset patch also ignores them. Before WP-FS6, check output alone counted as work. continue-diff.md then showed the live diff and not the reset patch with Claude's work.
  - continue-diff.md from a saved patch drops the sections of the app files (dropFiles).
  - The patch of a reset (undo) leaves the app files out, also the setup files.
  - The patch of a full reset at the step end (resetAll, resetStep) leaves the app files out. The Write and Edit targets of the running step stay in.
  - When only app files are left, that patch keeps them. So the step row names a saved patch, not "no file: the app could not save them". The patch of the problem paths does not change.
  - The rule is never "the files that Claude did not write". Each backup patch comes before `git clean -ffd`, and a cut run can store no `written`. That rule could delete Claude's own new files (spec.md section 6.7: fail toward the commit, never toward a drop).
  - The commit, matchBase, and the repair put-back keep the set without the flag. The commit takes only the new files that a Claude step wrote.
  - Limits:
    - A file that a Claude Bash build writes stays visible when no check wrote it first. Spec.md section 6.21.5 treats it as Claude's work.
    - A check file that a Claude Bash command rewrites stays an app file, as a tracked stamp does.
    - A Write or Edit call that the app did not store before it stopped does not reclaim its path.
- As built (WP-FS7, 2026-12-13): three more places ignore the new files of the checks.
  - clean() counts the app files as new files. Before WP-FS7, check output made the check head null. A stale baseline then never ran again, and gateDone never held.
  - The fix-run compare uses the set with the flag. A fix run whose Bash only rewrites or deletes check output changed no file. The tracked stamp rule is the same.
  - The pointer uses the set with the flag. The main worktree keeps the files. The submodule reset removes them in the submodule, as it resets the tracked set there. A file whose content changed after the commands goes to a patch first. Each other untracked file stays (spec.md AC-PRG67).
  - A Write or Edit target of a Claude run leaves the set, so none of the three hides Claude's own new file.
  - The task DTO leaves out `made` and `madeNew`. The database keeps them. The web UI never read them.
  - Limits:
    - clean() reads the status of the main worktree only. Check output inside an edit submodule shows its gitlink as changed.
    - madeSet does not hold the setup mark files. The new ones no longer refuse the pointer, and they stay on disk (spec.md AC-PRG67).
    - The `large_repos` stop of a large build uses the set without the flag. New check files in a submodule still stop it.

## 5. C. Claude finds a fix (fallback)

### 5.1 What Claude may change

| Target | Goes into the PR | Allowed | Risk |
|---|---|---|---|
| Project files, to work around the app | yes | No (R1) | not applicable |
| Project files, when the change of this part breaks a check | yes | Yes, in the normal fix runs (unchanged) | Medium. The own review and the user's look before push cover it. |
| Worktree-local files: ignored files, `.git/*`, git config | no | No. A file there feeds the next app-run command outside the sandbox, with no review. pathRules refuses ignored writes (implement.ts:329-333), and gitstate restores the git folder (BRIEF 3.5:157). | High |
| App command store: argv, time limit, a new setup command | no | A proposal only. Each one needs the user's Approve, and nothing runs before it. | High, gated |
| App env: Isolate home, shell mode | no | No. These are user settings with their own warnings. The app sets no CI variable (Q1). | High |

### 5.2 The run

- Name: a repair run, a fix-mode step with item `repair` and session purpose `repair`. It resumes the part session when the resume guard holds, so it can recall a workaround from the build run.
- Tools: the fix-run tools without Edit and Write (where the tool list is built is unverified: implement.ts startStep or agents.ts). Bash comes from the repository mode. Backstop: a tracked change after the run that the command-made set does not explain goes back with restorePaths (worktree.ts:487-499), after a saved patch, with a note.
- Inputs:
  - The trusted step.md: the reason; each failed command with its id, kind, name, argv, and exit code (or not-run reason or time limit); its base result (red with the same argv, green, or not run); the paths that the part changed since its base; the whole command list; and the part-repo facts (section 9).
  - The untrusted failure.md: checkFailure of the failed check step (loop.ts:425-443). Setup uses the same function.
- Result: the existing `checkCause {cause: env | code, quote}` (shared/task.ts:1202-1206), plus a new `commandChange` list (at most 3). The quote must appear in a failed command's output (quoteFound, loop.ts:455-459).

| Outcome, in this order | Next reason |
|---|---|
| Denied path, git state change, allowRequest, cut run, or failed run | the existing paths |
| At least one proposal passes 5.4 | `command`: "Claude proposes a command change." |
| checkCause env, quote found | `red/check_env`, or `red/setup` from setup, with "Claude says: <quote>" |
| checkCause code, quote found | the reason before, with "Claude says the change of this part breaks <name>. Continue runs the fixes." |
| Nothing usable | the reason before, with the note "Claude found no fix." |

### 5.3 Start and bound

- A button on `red/setup`, `red/setup_time`, `red/check_env`, `red/check_time`, `red/checks`, and `question/red_before`. It is the resume option `repair` with the part. There is no auto start (decision Q3).
- The route refuses with 409 while a driver works, when the reason has no check step, and at the cap. The cap is REPAIR_MAX = 3 repair rows per part after the restart mark, counted from the rows. At the cap, the button hides and the text says "Change the commands in Settings, Commands."
- `question/red_before`: "Let Claude find a fix" becomes the main button. Continue moves to More and keeps its behavior. After a repair run of the part ended, "Continue: fix the checks" is the main button, and "Let Claude find a fix" moves to More (UX audit of 2026-12-22, finding 9). The reason text drops "Continue lets Claude try to fix it."

### 5.4 Proposal checks (app code, before the reason)

- Proposals count only from a repair run. A field from another run is dropped with a note.
- Each one must pass the taskCommand schema. Its id must be an existing command id, or null with kind setup to add a setup command. No proposal removes a command.
- Refused:
  - An argv[0] that program()/hostProgram rejects (checks.ts:47-74).
  - An argv[0] that is a repo-relative file which the part added or changed, or which is untracked.
  - Any argv item that resolves into the task folder outside repo/, such as ./scratch, ./context, or ./out.
  - An argv and time limit equal to the stored ones.
  - A name clash with the result list (nameClash).
- The proposal stores `old`, the stored argv and time limit at that moment.
- Env form: when the basename of argv[0] is `env`, the panel lists each `NAME=value` item as "Sets NAME=value for this command." The prompt forbids any variable or switch that turns on CI mode, signing, uploads, or deploy steps. The panel shows every added argv item marked, so no switch is hidden (R2).
- Approve (POST /api/tasks/:id/commands/:step):
  - It needs the `command` reason of that step and the task version.
  - It refuses with 409 when the stored command no longer equals `old`.
  - It writes commands_json for the repository and records the decision. It clears the reason and lets the part go on. Since 2026-12-17 it writes the list of the task (task-commands.md R4).
- After Approve, GO runs setup when the setup hash changed, and the gate when the check list hash changed (loop.ts:1629-1639). The baseline does not run again. onBase compares by argv, so failure.md says "the command `<old argv>` also failed on the part base" (loop.ts:375-383).
- Scope: the repository, as the plan approval and Settings do (tasks.ts:612-615). The panel says "This changes the command for every task of <repo>."
- Reversed on 2026-12-17 by the user (task-commands.md section 5, answer 1): an Approve changes the list of this task only. The panel says "This changes the command for this task only." or "This adds the command to this task only." The check box "Also save it for new tasks of <repo>", off by default, also saves the change for new tasks of the repository (task-commands.md R8).

### 5.5 As built (WP-FS4)

- Tools: claude.ts implementArgs builds `--tools`, `--allowedTools`, and the rl-main tools from IMPLEMENT_TOOLS. ImplementSpec readOnly uses READ_TOOLS instead. jobs.ts ImplementRunStart readOnly and implement.ts StepInput repair pass it on. Bash still comes from the repository mode.
- Open manual gate G-FS4: a real-CLI resume of a repair run without Edit and Write. Gate B37 U99 covers a resume without Bash and Agent only. The user runs it. Build a part, and stop it at a red check. Click "Let Claude find a fix". Check the init tools and the result of the resumed run.
- Session: the repair run resumes the part session only when the resume guard holds. Else it runs with no session and keeps no transcript. So the first build run of a part never resumes a repair run. A repair run gets no continue files and no Bash file lines. Q.claudeRan and Q.lastClaude leave out repair rows, so a later build run gets no continue.md from a repair run.
- Prompt: implementPrompt has its own repair branch for a new run and for a resumed run. It has no change, plan, tick, test, or ./out rule. Its mode line is `- Mode: repair`. capabilityLines takes readOnly and says "You have no Edit or Write tool."
- Facts: partRepoLines holds the part-repo facts of section 9. Every manifest gets them: build, fix, instruct, and repair runs, and the build-tool list of the interview and spec runs. The Bash lines come only with Bash. The HOME line comes only with Isolate home on.
- commandChange: WP-FS4 adds no commandChange field to implementResult. So the JSON schema refuses it, and no note is needed. The prompt asks Claude to name a wrong command in summary. Claude gives its ID and the argument list or time limit that works. That outcome is "nothing usable", and the Log row shows the summary. WP-FS5 adds the field.
- step.md: it lists the reason key, each failed command, its result, and its base result. It lists up to 200 changed paths since the part base, every approved command with its time limit, and partRepoLines. Setup never runs on the base. step.md is trusted, so it holds no reason text: a reason text can hold a quote from command output. failure.md is checkFailure of the check row.
  - As built (WP-FS7): on question/red_before with no fresh base, the base result comes from the old base row (spec.md section 6.7, Baseline). Each such result ends with ", when another app version ran it with the same setup commands". failure.md keeps the fresh base only.
- Check step: a reason that names a check row uses it. A red/check_env of a fix run names the fix row. The route then takes the check row with the same item before it (Q.checkBefore). The check row must hold a failed command.
- Outcomes: the new reason keeps `step` = the check row. So "See why", "Change the time limit", and "Run setup again" act as before. The code line of setup has no "Continue runs the fixes", because Continue runs setup again. A cause whose quote the output lacks adds the note REPAIR_QUOTE_LOST. It counts as nothing usable. "Nothing usable" adds "Claude found no fix." to the reason text and to the row notes.
- No pile-up: the repair row stores the reason that it left (repair.set). When the route sees that reason again, it takes the reason before that run. So the texts of three runs do not add up.
- Cap: the count leaves out a row that the loop wrote for the same click (repair.again). requeue writes such a row after a first cut or a failed resume. The count also leaves out a waiting row that a stop cancelled. endStep keeps StepDetail.repair. The route answers 202.
- Store: before a repair run, startStep copies each changed tracked file. It also copies each untracked file that git does not ignore. The copies go to `<task folder>/repair/part-<ord>/`, outside the part folder and the git folders. snap.json comes last and names the step row. No repair run starts without the store.
- Put-back: after the run, the app puts back each file that the run changed, apart from the command-made set. It runs right after the hooks restore and before the path check, on every run end. It also runs when the git state restore or the hooks restore failed. Git is denied in a repair run, so HEAD has not moved. The step then fails with the first error, but no change of the run stays. A tracked file that was clean goes back to HEAD. A new untracked file goes. A file that was changed or untracked before gets its bytes and mode from the store. So the work of the part stays. A folder, a link, and a gitlink never count. No write follows a link.
- Patch and note: savePatchSync writes `<step>.repair.patch` first, and `-<task_repo>` for other repositories. The row gets the note "The app put back N files that the run changed: <paths>. <file> holds the changes." StepDetail.patch stays null, because a patch mark means a reset to the Continue rule. A failed put-back stops the task, as a failed git state restore does.
- Ignored files: the put-back leaves them. The existing path check judges them (ignoredChanges).
- Restart: section 5.6 holds the recovery of a cut repair run.
- Rows after the run: claude() handles the end of a repair run as for any fix row. This covers a denied path, a git state change, an allow request, a question, a cut, and a failed run. Continue on a repair row whose state is not ok writes it again, as for a follow-up row (goOnReason requeue). So "Continue gives one more run" holds. After an allow request or a question, Continue runs no repair. GO runs the failed commands again.
- Cancel: Stop, Skip, and Start again (stopSends) cancel a waiting repair row. Hold (cancelRepairs) cancels it too. The note is "Stopped. The search for a fix did not start." partIdle treats a waiting repair row as a waiting message. A restart fails a waiting row (SQL.failSteps).
- UI: rowPhase maps fix/repair to following, so Hold is not offered. The working text is "<runner> looks for why the commands fail." The stage badge is "Find a fix", and a stop says "looking for why a command fails". model.ts repairsOf counts the rows as loop.ts does. At the cap the button hides, and the detail line says "Change the commands in Settings, Commands." The Log row "Find a fix" shows the cause, the quote, and "<runner> says: <summary>".

### 5.6 Recovery of a cut repair run (WP-FS4 round 2)

- Before: SQL.cut found the cut repair row as a fix row, and keepCut checked it as any run. When the git state check and the path check passed, keepCut kept the work. So the changes of the repair run could reach a commit. In Most commands or Unrestricted mode, keepCut did not keep the work. Continue then reset the part with a patch, and that patch held the changes of the repair run too.
- After: SQL.cut also reads kind and item. For a repair row, keepCut first puts back the files of the run from the store. It writes the patch and the note. The put-back needs snap.json of the same step row. Then keepCut checks the git state and the path check as before. The shell mode does not count, because no file of the run stays.
- When the checks pass, the step gets checked and the note "The app stopped during the repair run. It put back the files of the run, and the git state passed the check. Continue keeps the work of the part."
- When the git state differs or the path check fails, the step stays unchecked. Continue resets the part with a patch, and that patch holds only the work of the part.
- When the store is missing or names another step, the app cannot put back the files. The step stays unchecked with a note, and Continue resets the part with a patch. This happens only when something deleted the store during the run.
- A part with several repositories has no git snapshot. Its repair row gets the put-back and the note, and it stays unchecked, as before.

### 5.7 As built (WP-FS5)

- Result: implementResult.commandChange has exact caps only on the id and the argv list, so a cut never changes an argument. The name, the kind rules, and the time limit range are app checks, so a bad entry gives a note, not a failed run. implement.ts gives the note COMMAND_DROPPED to a commandChange of any run other than a repair run. That covers resolve steps, which do not pass claude().
- Checks: proposals.ts checkChanges runs the checks of section 5.4 in order and gives one note per refused entry. A change of an approved command keeps its stored name and kind. A different kind is refused, because the kind decides when the command runs. Two entries for one command: the second is refused. A path counts by its text and by its real path, so a link, a junction, and a Windows 8.3 name resolve. The value of a `--name=value` item counts too. An argv[0] in repo/ must be tracked and unchanged since the part base (git ls-files and git diff against the base). The `.git` link names the git folder, so a hook as argv[0] is untracked and refused. A bare argv[0] counts by the file that PATH gives (program()), because an entry of PATH can name a folder in repo/ or in the task folder.
- CI, signing, uploads, deploy: the app refuses only an env form that sets CI (Q1), and an env -S or --split-string item, which hides the variables in one text (R2). A list of switch names for signing, uploads, or deploy steps would be a guess per project, so the app does not keep one. The prompt forbids them, and the panel marks each added item.
- step.md: each argv shows as its JSON list, as commandsFile does. The time limit shows in seconds too. Claude can then give the exact list back.
- Reason: command keeps the repair row as its step, and repair.set holds it, so the no-pile-up rule of section 5.5 still holds after a Discard of all. The open decisions and the reason go in one transaction (reason() takes a write that holds only with the reason). A Stop or a hold that comes before it drops the entries with the note PROPOSALS_DROPPED. So does a reason that no row can keep. A reason of another part parks the reason command on the part row (holdBlocked), and the entries stay open.
- Route: loop.ts commands. It answers 202 after an Approve, because the part goes on, and 200 after a Discard of all. As after Allow, the driver gets no reason before, because the changes are decided. A stale change shows in the panel (TaskCommandAskDto.stale), and its Approve radio is off.
- Drop: stopSends drops the open entries, so Stop, Skip, and Start again do. advance drops them when the task ends (done, also by Close) or fails.
- UI: CommandProposal.tsx reports "Pick Approve or Discard for each change first." through onHold, as PlanTab does, so the header Continue stays off. The Log row "Find a fix" lists each change with its decision.
- Restart: in the state open no step is open, so recoverTasks leaves the reason. After the Approve commit and before the driver, the recovery sets error/restart, as after any Continue. Continue then runs the changed commands.

## 6. State machines

The task and part machines do not change. Reasons live in blocked_json, and the task stays `implementing` or `ready`.

### 6.1 Phase machine (machine.ts:240-297): one new guard, no new state, no new event (machine.ts:6)

| From | Event | Guard (first that holds) | To |
|---|---|---|---|
| idle | GO | **repair (new)** | following |
| idle | GO | setup | setup |
| idle | GO | baseline | baseline |
| idle | GO | follow | following |
| idle | GO | run | building |
| idle | GO | checks | checking |
| idle | GO | critic | critic |
| idle | GO | review | reviewing |
| idle | GO | none holds | refused (the part has no work) |
| idle | UPDATE | none | updating |
| setup | CLEAN, WAIT, STOPPED | none | idle |
| baseline | CLEAN, WAIT, STOPPED | none | idle |
| building | RUN_DONE | none | checking |
| building | RUN_OPEN | continuesLeft, or none | idle |
| building | RUN_CUT | firstCut, else none | building, else idle |
| building | WAIT, STOPPED | none | idle |
| checking | CHECKS_GREEN | none | idle |
| checking | CHECKS_RED | afterUpdate, redBefore, triesLeft, else none | idle, idle, fixing, idle |
| checking | WAIT, STOPPED | none | idle |
| fixing | RUN_DONE | unchanged, else none | idle, else checking |
| fixing | RUN_CUT | firstCut, else none | fixing, else idle |
| fixing | WAIT, STOPPED | none | idle |
| critic | POINTS / CLEAN / STOPPED | none | judging / idle / idle |
| judging | RUN_DONE | none | checking |
| judging | RUN_CUT | firstCut, else none | judging, else idle |
| judging | WAIT, STOPPED | none | idle |
| reviewing | POINTS | roundsLeft, else none | judging, else idle |
| reviewing | CLEAN, WAIT, STOPPED | none | idle |
| following | RUN_DONE | unchanged, else none | idle, else checking |
| following | RUN_CUT | firstCut, else none | following, else idle |
| following | WAIT, STOPPED | none | idle (a repair run always ends here, or through RUN_CUT) |
| updating | CLEAN / CONFLICT | none | checking / resolving |
| updating | WAIT, STOPPED | none | idle |
| resolving | RUN_DONE | none | updating |
| resolving | WAIT, STOPPED | none | idle |

- Guard repair: a waiting fix row with item `repair` exists after the restart mark.
- It stands before setup, so a repair runs before a setup that is due again.
- FOLLOW stays without `repair` (loop.ts:564-568), so the follow guard does not see the row.
- Q.started leaves out repair rows (loop.ts:661-662). A repair before the baseline then does not stop the baseline from running.

### 6.2 Repair row (task_step, kind fix, item repair; the CHECK of 037_task_update.sql:7 already allows fix)

| From | Event | To | Effect |
|---|---|---|---|
| none | resume option repair accepted | waiting | The reason clears. detail.repair = {from, step, before} |
| waiting | GO picks it | running | startStep with purpose repair |
| waiting | Stop, Start this part again, hold | cancelled | as a waiting message (loop.ts:984-986) |
| running | the run ends with a result | ok | the outcome table of 5.2 |
| running | the run ends without a result | failed | error/run (loop.ts:1390-1396) |
| running | first turn cap or time limit | running (attempt + 1) | existing RUN_CUT |
| running | Stop, or the app stops | cancelled | existing |
| running | app restart | failed | error/restart. keepCut puts back the files of the run first (section 5.6). |
| failed (an ended row whose state is not ok) | Continue on its reason | a new waiting row with repair.again | goOnReason requeue, as for a follow-up row (as built) |
| waiting | app restart | failed | SQL.failSteps (as built) |

As built: Stop, Skip, and Start again cancel through stopSends. Hold cancels through cancelRepairs. The cancel note is "Stopped. The search for a fix did not start." A first cut and a failed resume write the next row through requeue with repair.again. So the cap counts one click once.

### 6.3 Proposal decision (StepDetail.proposals[n].decision)

| From | Event | To | Effect |
|---|---|---|---|
| none | the repair run ends with a proposal that passes 5.4 | open | reason `command` |
| open | Approve, stored command equals old | approved | commands_json is written |
| open | Approve, stored command differs | open | 409, "The command changed since Claude proposed it." |
| open | Discard | discarded | none |
| open | Stop task, Skip, Start this part again, or Close | discarded | note "dropped" |

When no proposal of the step is open, the next reason follows: any approved gives no reason and the part goes on. All discarded gives `repair.before` back.

As built: machine.ts proposalMachine, with the events APPROVE (guard same), DISCARD, and DROP. approved and discarded are final. decide() in proposals.ts is the only writer of a decision. The route applies the choices of all proposals of the step in one transaction, so one 409 changes no decision. A Stop, a hold, or a reason that no row can keep between the run end and the reason drops the proposals at once (none to discarded, with the note). A reason that waits on the part row keeps them open. A task that fails or ends drops them too (DROP).

| From | Event | Guard | To | Sender |
|---|---|---|---|---|
| open | APPROVE | same | approved | POST /tasks/:id/commands/:step |
| open | APPROVE | not same | open (refused, 409) | the same route |
| open | DISCARD | none | discarded | the same route |
| open | DROP | none | discarded | stopSends (Stop, Skip, Start again), advance to done or failed, repairRun when the reason does not hold |
| approved, discarded | any | none | refused | none |

### 6.4 Reasons (blocked_json, per part)

| Reason now | Action | Next |
|---|---|---|
| red/setup, red/setup_time, red/check_env, red/check_time, red/checks, question/red_before | Let Claude find a fix (count < 3) | no reason. The repair row waits. |
| none (repair ran) | 5.2 outcomes | command, red/check_env, red/setup, or the reason before |
| command | Continue with at least one Approve | none. GO goes on. |
| command | Continue with all Discard | repair.before |
| command | Stop | stopped (existing) |

### 6.5 The `.git` link (A)

| Found at `<repo>/.git` | App action |
|---|---|
| A link to the git folder | ok |
| A file `gitdir: <git folder>` (old layout) | Replace it with the link (migration). |
| Missing, another file, a folder, or a link elsewhere | Remove it without following, then write the link. Inside a step, the git state check item stays as today. |

## 7. UI

- Reason row (model.ts:1058-1081): "Let Claude find a fix" goes in More for `red/setup`, `red/setup_time`, `red/check_env`, and `red/checks`. It is the main button for `question/red_before` until a repair run of the part ended (section 5.3). It hides at the cap.
- Proposal panel (new CommandProposal.tsx, modeled on AllowAsk.tsx):
  - One row per proposal: the command name and kind; "Old" and "New" argv in monospace with removed items struck through and added items marked; the time limit old and new; the "Sets NAME=value" lines; "Claude says: <why>"; and "This changes the command for every task of <repo>."
  - Approve and Discard per row, with no default. "Continue" stays disabled until every row has a choice.
- Log tab: the repair row is titled "Find a fix". It shows the cause, the quote, the proposals with their decisions, and any backstop note. A commit row shows "Not committed: N files that your setup or check commands changed".
- Settings > Commands: no change. It shows the approved argv.

## 8. Data and schema (no SQL migration for A, B, or C)

- shared/task.ts:
  - `implementResult.commandChange`: up to 3 items of {id (command id or null), kind, name, argv, timeoutSec, why (max 300)}, default empty.
  - StepDetail: `repair` {from, step, before}, `proposals`, and `made`.
  - BLOCKED_KINDS: add `command`. REASON_EXITS: add `command`, and the repair exit on the five reasons.
  - SESSION_PURPOSES: add `repair`. TaskResumeInput option: add `repair`. Add `REPAIR_MAX = 3`.
- SetupMark gains `changed`.
- Route: POST /api/tasks/:id/commands/:step, with zod input {version, decisions: [{n, choice: approve | discard}]}.
- tasks.ts: Q.setCommands updates commands_json only.
- Q1 = remove: no CI switch column and no migration.

## 9. Prompts (ASD-STE100)

- Part-repo facts (capabilityLines, capabilities.ts:86-120, for every build, fix, and repair run):
  - "The part repo is a git worktree. Its .git is a link to the app's git folder. Refs and config live in the shared folder."
  - "The app's git runs no hook. A hook that a build writes to .git/hooks never runs on app commits."
  - "The git in your Bash commands runs no hook. After each step, the app removes a hook that the step wrote."
  - "The app runs the approved commands in repo/, with no token." Then "HOME is a temp folder." when Isolate home is on. The app sets no CI variable (Q1).
  - "Your Bash commands use your real HOME."
  - "Sparse checkout hides <list>. You cannot edit those paths."
- Repair lines (fix mode, purpose repair):
  - "./context/failure.md holds the output of the failed commands. ./context/step.md lists the commands and the facts of the part repo."
  - "Find why the command fails. Change no file. You have no Edit or Write tool."
  - With Bash: "Run the failing command first to see the failure."
  - "Decide one cause. code: the change of this part breaks the command. env: the computer lacks a tool, a host, or a file. command: the approved argument list or time limit is wrong."
  - "For code or env, set checkCause and copy the line of the output that shows the cause into quote."
  - "For command, propose the full new argument list in commandChange, with the command ID, the time limit, and why."
  - "Do not change the project to suit the app. The project must build in the part repo as in a normal clone."
  - "Do not propose a variable or switch that turns on CI mode, signing, uploads, or deploy steps."
  - "A proposed command may not name a file in ./scratch, ./context, or ./out, or a file that this task changed. The app refuses it."

## 10. Tests (the fake claude only, local repos only, no live service)

- WP-FS1: the G-FS1 items in tests/tasks/worktree.test.ts. Also: migration of a `.git` file to the link; the no-hooks folder retired with its file names logged; shellEnv carries the hooks override (shell.test.ts); gitstate link restore (gitstate.test.ts); and recover.test.ts with a link in cut_json.
  - As built: item 9 and the cut runs with a link in cut_json are in tests/tasks/implement.test.ts, because the Claude step and cut run fixtures live there. checks.test.ts checks that app-run commands get no CI variable.
  - The restart wipe: implement.test.ts (a cut implement step and a cut resolve step with hooks, and a clean one with no note), repos.test.ts (submodule worktrees), added.test.ts (the added worktree), and gitstate.test.ts (the other part keeps its hooks).
- WP-FS2 (tests/tasks/loop.test.ts, worktree.test.ts):
  - As built: the loop.test.ts block "tracked files that the commands change stay out of the commit" holds the stamp, the Write, the `sed -i` and delete, the Bash rewrite with continue.md, and the Start again with setup rows. worktree.test.ts holds the commitStep keepOut and the setup mark reset. The gitlink row is in tests/tasks/instruct.test.ts, because the submodule fixture (multiTask) lives in update-fixture.ts.
  - Round 2: loop.test.ts adds the lock file of a Bash install, the reset patch with continue-diff.md, mainPath, madeSet, and dropFiles. pointer.test.ts, eol.test.ts, and update.test.ts each add one row with a dirty kept path or a dropped setup mark.
  - A check script rewrites a tracked stamp. The commit leaves it out with the note.
  - A Claude Edit of the same path takes it in.
  - A deletion and a gitlink still go in.
  - Setup `changed` plus a reset runs setup again.
  - gateDone and continue.md ignore the stamp.
  - A fake Bash rewrite after the baseline stays out.
- WP-FS6 (new untracked files of the checks):
  - base-checks.test.ts: a new session after a question gets the live diff files. They hold Claude's file and no check output. The first run stores no `written`.
  - loop.test.ts: the patch of a reset and its continue-diff.md hold Claude's files and no check output. The Claude rows store no `written`. A check file that a fix run edited stays in through its tool call.
  - loop.test.ts, madeSet unit test: madeNew and its reclaim. `written`, a tool call with no result, and the running step each reclaim a path. The set of the commits does not change.
  - base-checks.test.ts: check output on disk after a reset does not hide the reset patch. The new session gets the patch with Claude's file.
  - implement.test.ts: the patch of a full reset at the step end leaves out the app files. It keeps Claude's files. A reset with only app files left still saves a patch.
  - repos.test.ts: the same rule per repository (resetAll).
- WP-FS7 (check output in three more places, the old base row in the repair run):
  - base-checks.test.ts: check output on disk does not stop a stale baseline from running again. The task DTO has no `made` and no `madeNew`.
  - base-checks.test.ts: a fix run whose Bash only rewrites check output gives check_env after one fix run.
  - pointer.test.ts: new check files do not refuse the pointer. A new file that Claude wrote refused it until AC-PRG67 of spec.md. The submodule reset removes the check file there.
  - base-checks.test.ts: the repair run on the red_before stop of an old row gets the base result with its mark. A row with other setup commands gives "not run". baseline.md names the old row.
- WP-FS3 (folded into WP-FS1 by Q1): checkEnv adds no CI variable (checks.test.ts). No switch, Settings save, or capability line exists.
- WP-FS4 (tests/tasks/machine.test.ts, which covers every state and event pair with the new guard; a new tests/tasks/repair.test.ts):
  - `red/setup`, then repair, then setup again before the baseline, and the baseline still runs.
  - `red_before`, then repair, then env with a quote, gives `red/check_env` with the quote.
  - The code cause gives the reason before.
  - Nothing usable gives the reason before plus the note.
  - The cap gives 409. A busy driver gives 409.
  - The backstop restores a tracked Bash change.
  - The prompt snapshot. tests/web/tasks-model.test.ts covers the buttons per reason key.
  - As built: tests/tasks/repair.test.ts holds these cases. The setup case checks the argv with no Edit or Write, no session, and step.md. It also checks a first build run with the full rules and no continue.md. Other cases: the resumed repair run and its prompt, and the env, code, and nothing-usable outcomes. Also: the quote check, no pile-up, the cap, the other 409 cases, a cut, and Continue after a second cut. The backstop case covers a clean file, a changed file, a new untracked file, and an untracked build file. It also covers the command-made set, the patch, and the note. Also: a repair run that an app restart cut, a check_env of a fix run, and a repair in ready. Hold, Skip, and Start again run through their routes. The last case cancels a waiting row through stopSends. machine.test.ts holds the guard in its table, the guard grid, the Mermaid diagram, and the repair edges. tests/web/tasks-model.test.ts holds the button per reason key, the cap, and the Find a fix Log row. tests/e2e/task-shell.e2e.ts clicks the main button on red_before.
- WP-FS5:
  - A proposal for the build argv gives reason `command`. Approve writes commands_json, and the gate runs with the new argv.
  - Discard gives the reason before.
  - A stale `old` gives 409.
  - Each refusal of 5.4 drops the proposal with a note: unknown id, rejected program, ./scratch path, changed repo file, name clash, same argv.
  - A field from a non-repair run is dropped.
  - zod and version 409 on the route. The panel renders the diff and the "Sets" lines.
  - As built: tests/tasks/command-proposals.test.ts holds each check of section 5.4 with its note, envForm, the stale check, and the list of Approve. tests/tasks/repair.test.ts holds the loop cases: Approve with an app restart in the state open and a green gate with the new argv; the route refusals (version, step, the choice list, zod through the app, a stale old, Continue) and Discard of all; a new setup command with a mixed choice; the refusals through a real repair run; a fix run with a commandChange; Stop in the state open and a Stop between the run end and the reason; Start again, Skip, and Close with an open change; a proposal at REPAIR_MAX; an app restart after the Approve commit; and Approve in ready. tests/tasks/machine.test.ts holds the proposal machine table, the guard grid, reachability, the single writer, and the Mermaid diagram. tests/web/tasks-model.test.ts holds the reason row, argvDiff, the panel, and the Log row. tests/e2e/task-shell.e2e.ts clicks Approve and Continue. tests/tasks/routes-grid.test.ts seeds the state command and lists the route. tests/shared/caps.test.ts lists the exact caps of commandChange.

## 11. Docs, screenshots, changelog

- README:
  - Section "Build a Jira task": "The part repo has a .git folder, as a normal clone has. A hook that your build installs never runs on the app's commits."
  - Replace the commit sentence of README.md:232 with: "A commit holds Claude's changes and the plan files. A tracked file that only your setup or check commands changed, such as a build stamp, stays out of the commit."
  - Add: "When setup or a check fails, 'Let Claude find a fix' asks Claude for the cause. Claude changes no file. It can propose a new command. The app saves it only after you click Approve."
- CHANGELOG (one version section):
  - "The part repo has a .git folder, so builds that write to .git/hooks work."
  - "Hooks that a build installs never run on app commits."
  - "Files that your commands rewrite stay out of task commits."
  - "Let Claude find a fix for failed setup or checks, with command changes that you approve."
  - Q1: "The app no longer sets CI=1 for your setup and check commands."
- README for Q1: "The app sets no CI variable, as a normal clone has none."
- spec.md: 6.7 (Setup, Baseline, Commit, the repair run), 6.8 (worktree link, hooks), 6.21.7. BRIEF: 3.5:155 (link and per-part hooks), 3.5:158-159 (proposals, CI).
- task-builder-v2.md 7.2: add the option "Let Claude find a fix" to the setup, check_env, and check_base asks. Add the cause `command_change` ("Claude proposes a command change"; primary "Approve"; other "Discard").
- Screenshots: add a demo task in the `command` state. Regenerate with `bun run screenshots` in WP-FS5. WP-FS4 adds the button image.

## 12. Work packages (strict order, one implementer at a time; A, B, and C share worktree.ts and loop.ts)

| WP | Scope (files) | Tier |
|---|---|---|
| WP-FS1 (A, the smallest useful first package), built | The G-FS1 tests first. worktree.ts (openWorktree, gitLinkOk, restoreGitLink, restorePaths, resetWorktree, hooks path), gitstate.ts, implement.ts:300, shell.ts shellEnv, review/workspace.ts gitSetup (retire no-hooks), SPARSE only if Q4 = yes, the tests of section 10, README, CHANGELOG, spec 6.8, BRIEF 3.5:155. Plus the CI removal of WP-FS3 (Q1). As built: openWorktree retires no-hooks, because it made that folder; gitSetup does not change. SPARSE does not change (Q4 = no). | implementer-xhigh |
| WP-FS2 (B), built | loop.ts (checks wrapper, set, setupFiles, clean, gateDone, snapshot, commit keepOut), worktree.ts (commitStep, setup mark, resetWorktree), implement.ts commitTask note, shared/task.ts StepDetail.made, tests, README:232, CHANGELOG. As built: setupFiles became appFiles. matchEol gained `skip`. madeSet, mainPath, and MARK moved to implement.ts, so pointer.ts can use them. The update runs setup before its checks. tests/tasks/fixture.ts and part-session.md invariant 8 allow the setup row beside the update row. spec.md 6.7 and BRIEF 3.5 state the rule. Section 4.2 lists the differences. | implementer-xhigh |
| WP-FS3 (CI), folded into WP-FS1 | Q1 = remove: checks.ts checkEnv adds no `CI=1`. BRIEF 3.5, spec 6.7, checks.test.ts, README, and CHANGELOG. No setting, migration, dto, web, or capability line. | done in WP-FS1 |
| WP-FS4 (C1, repair run), built | machine.ts guard, loop.ts (resume option, repairRun, factsOf, Q.started, red_before text), implement.ts prompt and tool list, capabilities.ts facts, shared/task.ts, web model.ts, TaskView, LogTab, tests, README, screenshot. As built: the tool list is in claude.ts implementArgs, through jobs.ts. shared/task-status.ts maps the repair row to following. shared/dto.ts takes the option. tasks.ts cancels a waiting row and reads the item of a cut row. worktree.ts has savePatchSync. TaskView needs no change. Sections 5.5 and 5.6 list the differences. | implementer-xhigh |
| WP-FS5 (C2, proposals), built | shared/task.ts schema, loop.ts proposal checks and reason, tasks.ts Q.setCommands, routes.ts route, web CommandProposal.tsx, data.ts, model.ts, demo data, screenshots, tests, README, CHANGELOG. As built: the checks and the decision helper are in proposals.ts, and the machine is machine.ts proposalMachine. shared/dto.ts has the route input and TaskCommandAskDto. TaskView, LogTab, and shared/task-status.ts take the new reason. step.md lists each argv as JSON. Section 5.7 lists the differences. | implementer-xhigh |
| WP-FS6, not built (Q3 = a button only) | loop.ts auto start, a run limit in Settings | none |

- The smallest useful first package is WP-FS1. It fixes fault 1 with no Claude run and closes the shared-hooks gap.

## 13. Invariants with evidence

1. App git never reads repo/.git: wtGit passes `--git-dir=<admin>` and `--work-tree` (worktree.ts:190-199, 47-48).
2. App git never runs a hook: the env key wins over config files (git.ts:107-123), and commits pass `--no-verify` (worktree.ts:721-725).
3. App-run commands come only from the store (checks.ts:220-234). A proposal enters runChecks only after Approve writes commands_json.
4. Claude's file changes pass pathRules and treeCheck: denied and hidden paths, ignored writes, links, and read-only repos (implement.ts:298-345, 359-394). gitstate restores the git folder before other app git reads it (BRIEF 3.5:157, gitstate.ts:15, 88-101).
5. GO takes the first guard that holds (machine.ts:238-261). New guards are allowed (machine.ts:6).
6. A failed setup writes no mark (loop.ts:2501, 2528). Q.started counts fix rows today (loop.ts:661-662).
7. commitStep stages every tracked change (worktree.ts:744). Only new files need a claim (implement.ts:1038-1049).
8. Update saves a patch and resets before it merges (loop.ts:3150).
9. task_step.kind allows fix (037_task_update.sql:7). blocked_json and detail_json are JSON, so A, B, and C need no SQL migration.
10. The cache is per repository and shared with reviews (workspace.ts:294-296). A changes nothing in it apart from the absolute commondir of each task worktree.

## 14. Decisions (user, 2026-12-04)

1. Q1. `CI=1` for app-run commands: remove it (option c). No switch and no migration. WP-FS3 became this removal and is part of WP-FS1. A normal clone has no CI variable. Test runners that look for `CI` to leave watch mode now run as in the user's shell.
2. Q2. Tracked files that commands rewrite: they stay on disk (option a), out of the commit and out of Claude's change lists. That is WP-FS2.
3. Q3. Start of the repair run: a button only (option a). WP-FS6 is not built.
4. Q4. `.gitmodules`, `.githooks/`, and `.husky/` stay hidden (option b). SPARSE does not change.

Checked by gate G-FS1 (section 3.6), or still unverified:

- Verified: git resolves an absolute commondir through a junction. Worktree prune keeps the entry. With the relative `../..` that git writes, git through the junction says "not a git repository".
- Verified: Bun creates a junction with `symlinkSync(..., "junction")`, and `rm` of the part folder does not follow it.
- Whether Claude Code `--restricted` refuses Edit under `repo/.git`. gitstate restores that folder either way.
- Answered by WP-FS4: claude.ts implementArgs builds the tool list of every implement run. ImplementSpec readOnly drops Edit and Write.
- Some hook installers refuse to install while core.hooksPath is set. The per-part path keeps that behavior.
- Which reason the reported task ended with: `red_before`, then `red/check_env`.
