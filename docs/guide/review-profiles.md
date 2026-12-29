# Review profiles

A profile sets how a run works: the prompt, the checks, the volume, the model, the effort, the advisor, the reviewer agents, the check step, the skills, and the MCP servers. Open Settings, Review profiles.

![Settings, Review profiles: the menu of the sections in the middle pane, and the open Review profile with its badges, its status line, the kind, and the prompt](../screenshots/settings-profiles.webp)

## Shipped profiles

The app ships two profiles: Review and Explain. An update removes the old Security and Over-engineering profiles when you never edited them, and keeps them when you did.

"Kind" sets Review or Explain:

- Review gives findings.
- Explain gives a walkthrough and no findings. An Explain profile hides Checks, Show, Reviewer agents, and the check step. They keep their values, so a change back to Review brings them back.

## Edit a profile

One profile is open at a time. Settings opens the first profile, or the profile of "Edit <profile>" in the review brief. A click on the header of a profile opens it and closes the open one.

A closed profile shows its kind, its shipped badge, its note, and one summary line. The summary names the model, effort, opt-in context, skills, MCP servers, and Experimental switches that are on. It also names a field that is not saved and a missing skill or MCP server.

When you edit Review or Explain, the app keeps only the fields you changed. The other fields get each shipped update.

- Each changed field shows a small reset button next to its label. Its tooltip shows the shipped value. A click sets the field back.
- The header shows "Shipped", "Shipped, N edits", or "Yours".
- A line at the top of the open profile names your changed fields.
- An update can change the shipped value of a field that you edited. Then the header adds "1 update", and the line names the field. "See the changes" shows both versions.

"Duplicate" adds a copy named "<name> copy" and opens it. You can change a copy freely. Profiles that you add or duplicate have no reset buttons.

"Improve prompt" proposes a clearer prompt. You see the changes before you apply them.

"Copy tools and switches to other profiles…" gives the other profiles these settings of the open profile: the skills, the MCP servers, the refuted findings choice, "Show low-confidence findings", and "Blind-spot checks". It asks first and names each profile that changes. The two switches copy only between review profiles, because Explain does not use them.

## The three groups

| Group | Fields |
|---|---|
| What to check | The prompt, the checks, and "Show". |
| What the review reads | "Public documentation", the Jira parent and sub-tasks, "Wait for the Jira task", "Stacked PRs", "Submodule changes", the skills, and "MCP servers and claude.ai connectors". |
| How the review runs | The model, the effort, the reviewer agents, and "Uses more of your Claude usage" with "Thorough review" and "Extra pass over changed tests". The closed fold "Advanced" holds the advisor, the check step, and the turn cap. |

The "Advanced" fold summary names their values, such as "Advisor on except in PR reviews, Check step on, Turn cap 100", or a field problem. Each switch shows a short chip with its measured result, such as "Gain not proven yet. Usage 1.25 times." Point at a switch to read the full result.

## What to check

The checks add checklists to the review:

- Security, Threads and races, Performance, Tests, Compatibility, Simplify (what to delete).
- In the closed fold "More checks": Docs and comments, Project rules, Matches the task, and the language checklists for C++, C, Python, C#, and Rust.

The checks use the same groups as the review brief.

## What the review reads

![Settings, Review profiles: the group What the review reads with Public documentation, the Jira parent and sub-tasks, Wait for the Jira task, Stacked PRs, Submodule changes, the skills, and the MCP servers](../screenshots/settings-profile-reads.webp)

| Switch | Default | Effect |
|---|---|---|
| Include the Jira parent and sub-tasks | On | Adds the parent and the sub-tasks of each fetched Jira issue to the task text. An issue without a parent gets its epic. |
| Wait for the Jira task | Off | Each PR run waits up to 100 s for the text of each task key and tries again after errors. A stored copy counts. Without the text, the run stops before Claude starts. |
| Stacked PRs | Off | A review of a PR that is stacked on another open PR gets the parent and child PRs and can read the parent change. |
| Submodule changes | Off | A review of a PR that moves a submodule gets the commits of the moved submodule. |

Notes:

- The parent or epic shows its key, summary, status, and description. Each sub-task shows its key, summary, and status. The run reads the parent once at its start. When that read fails, the run continues without it.
- "Stacked PRs" and "Submodule changes" apply to review runs only.
- "Wait for the Jira task" applies to reviews, re-reviews, Explain, Write description, Ask, reply drafts, Fix, and finding talks. A run reads up to 10 task keys. A stopped run shows "Failed." with the key and the reason, for example "Task ABC-12: Jira has no such issue, or the token may not see it." Start the run again, or click Fetch on the task chip. When the key is no task, click Skip on its chip. The wait holds the run slot, and Cancel ends it at once.

### Skills

Skills come from your Claude Code config.

- A review gets only the skills that you tick. Claude reads a ticked skill when it applies to the change.
- A skill marked Always use is read first in every run. Tick the skill before you mark it.
- Build a Jira task steps get all your skills and the skills of the repository. The run log lists the extra skills of a task step as available.
- A run never gets key or credential files from a skill folder, such as `id_*`, `*.pem`, `*.ppk`, `.env`, or a file that holds a private key. A skill whose SKILL.md holds a private key stays out.

### MCP servers and claude.ai connectors

MCP servers come from your Claude Code config. When a picked MCP tool reads your issue tracker, a review reads the acceptance criteria of the linked tasks with it, read only.

The MCP dialog also lists your claude.ai connectors under "claude.ai connectors". Claude Code connects them with your login. The app never reads that login.

- A connector that needs a sign-in shows the sign-in command and no tools. Sign in, then select "Check again".
- Connector tools follow the same rules as other MCP tools:

| Tool mark | Rule |
|---|---|
| Write | Blocked. |
| No read-only mark | Needs one confirm. |
| Read-only | Starts ticked. |

A run goes on without a picked connector that is gone or not connected. The run coverage names it.

## How the review runs

- Agent model and Agent effort default to "Same as the main run". They show its model or effort when the app knows it.
- The check step reads the code of each finding again. It confirms it, refutes it, or marks it low-confidence. You can turn it off or give it its own model and effort.
- "Refuted findings" in the check step: "Show last" keeps every refuted point in the Drafts list, last.
- "Show low-confidence findings" is a check box in the check step, next to "Refuted findings". It is on by default, because a hidden finding can be a real bug and the switch adds no usage. It acts only at the "Balanced" volume. A low-confidence finding above nit then shows in Drafts at minor, not in the fold "More".

### Advisor

With a model in "Advisor", a stronger model gives Claude advice at hard points in the runs of the profile, also in task steps. The shipped Review profile has Fable there. Explain and a new profile have Off.

"Also in PR reviews" says if the reviews of pull requests use the advisor too. It is off by default in the shipped Review profile. In our local test of 2026-12-22, reviews without the advisor used 58% less and took less than half the time. They found 45 instead of 49 of 87 known bugs, with 12 of 13 blocker and major bugs in both.

- It uses more of your plan.
- Reply drafts, Ask, talks, fixes, PR texts, and all steps of a Build task, also its own review, use the advisor whatever the box says.
- An advisor that you chose yourself stays on in PR reviews after the update.
- The advisor must not be a Haiku model.
- It must rank at or above the model of the profile and of the check step.
- The run log shows each advisor call, and the run details name the advisor model.

### Thorough review

"Thorough review" is off by default. With it on, the first full review of a PR runs twice at once and merges the findings.

- When both runs raise the same point, the app shows it once and hides the other copy.
- "Details" on the run line shows "Thorough review: 2 runs at once" and the number of hidden copies.
- It uses about twice the Claude usage.
- It turns off "What else?" and "Extra pass over changed tests".
- These runs run once: a re-review after new commits, the own review of a Build task, Explain, and every other run kind.

### Extra pass over changed tests

"Extra pass over changed tests" is on by default. One extra run reads only the changed tests, after the review and before the check step. It looks for tests that cannot fail, that hide a failure, or that check the wrong result.

- It runs only when the PR changes 200 or more lines in test files. A smaller PR uses no more than before.
- It runs in the first full review of a PR only. A re-review after new commits and the own review of a Build task do not run it.
- It raises the usage and the time of such a review. In our measurement of 29 PRs, the usage rose by 29% on average, and the pass ran in 20 of them.
- In that measurement, the reviews showed 11 of 33 known bugs without the pass and 16 with it. Most of these PRs had a known bug in a test, so expect a smaller gain on an average PR.
- "Thorough review" and "What else?" each turn it off. With one of them on, the extra pass does not run, also when its box is ticked. A line under the box then names each switch that blocks it, for example "Does not run while What else? is on." Turn off each named switch to run the pass.
- "Details" on the run line shows how many candidates the test pass found, or why it did not run.
- To turn it off, clear the box in each profile. Your own older profiles keep their setting.

## Experimental switches

"Experimental" at the bottom of each profile is closed by default. The closed fold shows how many switches are on. Its first line says: "No switch here has a proven gain. Each chip shows the measured result."

All its switches are off by default. The measured switches come first. The full result of each switch shows the change in known problems found, the case count, and the usage, or why it is not measured.

| Switch | Effect |
|---|---|
| What else? | Asks Claude once more in the same session for defects that it did not report: PR claims, spec contradictions, stated goals, and weak tests. "Thorough review" turns it off, and a line under the box then says so. It turns off "Extra pass over changed tests". |
| Companion edits and criteria | Checks the edits that must come with the change, and the acceptance criteria of the task. |
| Spec checks | Checks changed specs, designs, and plans for contradictions, unsupported claims, and broken goals. |
| Blind-spot checks | Makes a risk that the code proves a finding. Also names defects in changed tests, such as a hang, a skipped cleanup, or an assertion that cannot fail. Also names wrong or contradictory statements in changed documents. Most of these findings are minor. The gain is not measured, and it can cost more usage. |
