// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/jenkins-logs.md section 5, JL-3: the end of the log of one failed build, read from the CI server after the click on
// "Let Claude find the cause". No other code calls it. Each failure gives one sentence, and the user then pastes the log.
import { JenkinsError } from "../ci/jenkins";
import { log, redacted } from "../log";
import type { Settings } from "../settings";

export const CI_NO_SERVER = "No CI server is connected in Settings.";
export const CI_BAD_SERVER = "The app cannot use the CI server of Settings. Check its URL, its token, and its CA file.";
export const CI_NO_LINK = "Bitbucket has no link for this build, so the app cannot find its log.";
export const CI_LINK_OLD = "Bitbucket did not answer, so the app does not know the newest link of this build. It did not read the log.";
export const CI_LOG_OPEN = "Jenkins still writes the log of this build. Try again when the build ends.";
export const CI_LOG_GONE =
  "Jenkins has no log at the link of this build. The build can be deleted, or your Jenkins user cannot see the job.";
export const CI_LOG_EMPTY = "The log of this build is empty.";

// url: the link of the build status. text: no longer holds the tokens of the app. cut: the start of the log is not in text.
export async function readCiLog(
  settings: Pick<Settings, "jenkins">,
  url: string | null,
  stop?: AbortSignal,
): Promise<{ text: string; cut: boolean } | { error: string }> {
  try {
    const client = await settings.jenkins();
    if (!client) return { error: CI_NO_SERVER };
    if (url === null) return { error: CI_NO_LINK };
    const got = await client.readLog(url, stop);
    if (got.more) return { error: CI_LOG_OPEN };
    const cut = got.start > 0;
    // The cut can split a token of the app, and redacted() does not know a part of one. So the first, cut line goes.
    const text = redacted(cut ? got.text.split("\n").slice(1).join("\n") : got.text);
    return text.trim() ? { text, cut } : { error: CI_LOG_EMPTY };
  } catch (e) {
    if (!(e instanceof JenkinsError)) {
      log("CI log read failed: the settings of the CI server do not work.");
      return { error: CI_BAD_SERVER };
    }
    // The message can name the user and the job. The log line keeps only the kind and the status.
    if (!stop?.aborted) log(`CI log read failed: ${e.kind}${e.status ? ` ${e.status}` : ""}.`);
    return { error: e.kind === "not_found" ? CI_LOG_GONE : e.message };
  }
}
