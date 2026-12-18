// Queries shared by several areas. Feature-specific queries live next to their feature.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./ipc";
import type { Account, AppSettings, SenderLogo } from "./types";

/** Whether an account is still downloading its older mail. */
export function isDownloadingMail(a: Account): boolean {
  const p = a.mailProgress;
  return !!p && (p.listed < p.total || p.bodiesPending > 0);
}

/**
 * Accounts in their sidebar order. `watchDownloads` refreshes them every few seconds while a
 * full download runs, for screens that show its progress (it changes without an event).
 */
export function useAccounts({ watchDownloads = false }: { watchDownloads?: boolean } = {}) {
  return useQuery({
    queryKey: ["accounts"],
    queryFn: api.accounts.list,
    select: (accounts: Account[]) => [...accounts].sort((a, b) => a.position - b.position),
    refetchInterval: watchDownloads ? (q) => (q.state.data?.some(isDownloadingMail) ? 3000 : false) : false,
  });
}

/** Account by id, for colors and labels. */
export function useAccountMap(): Map<string, Account> {
  const { data } = useAccounts();
  const map = new Map<string, Account>();
  data?.forEach((a) => map.set(a.id, a));
  return map;
}

/**
 * The logo of a sender's domain, when Snail has downloaded one. Cached per domain for the
 * session; a "logos" change event refreshes it.
 */
export function useSenderLogo(email: string): SenderLogo | null {
  const { data: settings } = useSettings();
  const domain = email.includes("@") ? email.split("@").pop()!.toLowerCase() : "";
  const { data } = useQuery({
    queryKey: ["logo", domain],
    queryFn: () => api.mail.senderLogo(email),
    enabled: domain.length > 0 && settings?.senderLogos === true,
    staleTime: Infinity,
  });
  return settings?.senderLogos ? (data ?? null) : null;
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: api.app.settings, staleTime: Infinity });
}

/**
 * Saves the whole settings object. Saves run one after another, and the refetch waits for the
 * last one, so quick successive changes can't be undone by a stale read.
 */
export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["settings"],
    scope: { id: "settings" },
    mutationFn: (s: AppSettings) => api.app.saveSettings(s),
    onMutate: async (s) => {
      await qc.cancelQueries({ queryKey: ["settings"] });
      qc.setQueryData(["settings"], s);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ["settings"] }) <= 1) qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
}
