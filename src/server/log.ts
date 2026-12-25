// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

const secrets = new Set<string>();

// Every value given here is replaced in each later log line.
export function redact(value: string) {
  if (value) secrets.add(value);
}

// The text without the stored values. jenkins-logs.md section 3: a build log can hold a token of the app.
export function redacted(text: string): string {
  let out = text;
  for (const s of secrets) out = out.replaceAll(s, "[redacted]");
  return out;
}

// The only log output of the server. Never pass request headers.
export function log(message: string) {
  console.log(redacted(message));
}
