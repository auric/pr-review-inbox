// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The one offer of desktop notifications, on the first long run (docs/plans/ux-audit-2026-12-22.md finding 14). The browser asks for its
// permission only after the click on the offer.
import { type ReactNode, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { RunDto, SettingsDto } from "../../shared/dto";
import { answerOffer, notifyPermission, OFFER_KEY, offerAnswered, offerIn } from "../notify";
import { useSaveSettings } from "./data";

export function useNotifyOffer(settings: SettingsDto | undefined, runs: RunDto[] | undefined): ReactNode {
  const save = useSaveSettings();
  const [answered, setAnswered] = useState(offerAnswered);
  const [shown, setShown] = useState(false);
  // The browser gave no permission. The text stays until Close.
  const [refused, setRefused] = useState(false);
  const enabled = settings?.notifications ?? true;
  const starts = (runs ?? []).filter((r) => r.status === "running").map((r) => r.startedAt);
  const oldest = starts.length ? Math.min(...starts) : null;

  useEffect(() => {
    const wait = offerIn({ enabled, permission: notifyPermission(), answered, oldest }, Date.now());
    if (wait === null) return;
    const t = setTimeout(() => setShown(true), wait);
    return () => clearTimeout(t);
  }, [enabled, answered, oldest]);

  // An answer in another tab, or the switch in Settings, ends the offer here too.
  useEffect(() => {
    const sync = (e: StorageEvent) => e.key === OFFER_KEY && setAnswered(offerAnswered());
    addEventListener("storage", sync);
    return () => removeEventListener("storage", sync);
  }, []);

  const answer = () => {
    answerOffer();
    setAnswered(true);
  };
  async function turnOn() {
    if (!settings || (await Notification.requestPermission()) !== "granted") {
      answer();
      setRefused(true);
      return;
    }
    save.mutate({ baseUrl: settings.baseUrl ?? "", caFile: settings.caFile ?? "", notifications: true }, { onSuccess: answer });
  }

  if (!refused && (!shown || answered || enabled)) return null;
  return (
    <Alert role="region" aria-label="Notifications" data-notify-offer className="m-3 mb-0 w-auto">
      <AlertTitle>{refused ? "Notifications stay off" : "Get a notification when a run ends?"}</AlertTitle>
      <AlertDescription>
        {refused
          ? "The browser gave no permission. You can allow notifications in its site settings, then turn them on in Settings, Inbox updates."
          : "Runs can take a while. Leave this tab, and your desktop tells you when one ends."}
      </AlertDescription>
      {save.error && !(save.error instanceof TypeError) && <p className="m-0 text-sm text-destructive">{save.error.message}</p>}
      <div className="mt-1.5 flex flex-wrap gap-2">
        {refused ? (
          <Button size="sm" variant="outline" onClick={() => setRefused(false)}>
            Close
          </Button>
        ) : (
          <>
            <Button size="sm" disabled={save.isPending} onClick={() => void turnOn()}>
              Turn on
            </Button>
            <Button size="sm" variant="ghost" onClick={answer}>
              No thanks
            </Button>
          </>
        )}
      </div>
    </Alert>
  );
}
