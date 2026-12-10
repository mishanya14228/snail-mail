// Account mutations used by the settings screens, with optimistic updates so toggles and
// edits feel instant. The backend's "changed" events refresh everything afterwards.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/ipc";
import type { Account, AccountPatch } from "@/lib/types";

/** The eight account colors the backend assigns in turn. */
export const ACCOUNT_COLORS = ["#1a73e8", "#e8710a", "#188038", "#a142f4", "#d93025", "#12b5cb", "#e52592", "#f9ab00"];

export type AddFlow = null | "choose" | "google" | "imap";

interface AccountsUi {
  /** Which add-account screen is open in Settings → Accounts. */
  adding: AddFlow;
  /** For "Update password": the IMAP account whose settings prefill the form. */
  reconnect: Account | null;
  /** Account whose details are expanded in the list. */
  expanded: string | null;
  startAdd: (flow?: Exclude<AddFlow, null>) => void;
  startReconnect: (account: Account) => void;
  finishAdd: (newAccountId?: string) => void;
  setExpanded: (id: string | null) => void;
}

export const useAccountsUi = create<AccountsUi>((set) => ({
  adding: null,
  reconnect: null,
  expanded: null,
  startAdd: (flow = "choose") => set({ adding: flow, reconnect: null }),
  startReconnect: (account) => set({ adding: "imap", reconnect: account }),
  finishAdd: (newAccountId) =>
    set((s) => ({ adding: null, reconnect: null, expanded: newAccountId ?? s.expanded })),
  setExpanded: (expanded) => set({ expanded }),
}));

export function useGoogleClient() {
  return useQuery({ queryKey: ["google-client"], queryFn: api.accounts.googleClient });
}

function patchCache(qc: ReturnType<typeof useQueryClient>, f: (accounts: Account[]) => Account[]) {
  const before = qc.getQueryData<Account[]>(["accounts"]);
  if (before) qc.setQueryData<Account[]>(["accounts"], f(before));
  return before;
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["account-edit"],
    mutationFn: ({ id, patch }: { id: string; patch: AccountPatch }) => api.accounts.update(id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: ["accounts"] });
      const before = patchCache(qc, (list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(["accounts"], ctx.before);
    },
    onSettled: (_d, _e, { patch }) => {
      // Refetch once the last of several quick edits is saved, so none of them flickers back.
      if (qc.isMutating({ mutationKey: ["account-edit"] }) <= 1) qc.invalidateQueries({ queryKey: ["accounts"] });
      // Colors and names show up across mail and calendar.
      if (patch.calendarEnabled !== undefined || patch.color !== undefined) {
        qc.invalidateQueries({ queryKey: ["calendars"] });
        qc.invalidateQueries({ queryKey: ["events"] });
      }
    },
  });
}

export function useReorderAccounts() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["account-edit"],
    scope: { id: "account-order" },
    mutationFn: (ids: string[]) => api.accounts.reorder(ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ["accounts"] });
      const before = patchCache(qc, (list) =>
        list.map((a) => (ids.includes(a.id) ? { ...a, position: ids.indexOf(a.id) } : a)),
      );
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(["accounts"], ctx.before);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ["account-edit"] }) <= 1) qc.invalidateQueries({ queryKey: ["accounts"] });
    },
  });
}

/** After an account is added or removed, everything it contributed changes. */
export function invalidateAccountData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["accounts", "folders", "threads", "thread", "unread", "calendars", "events", "drafts"]) {
    qc.invalidateQueries({ queryKey: [key] });
  }
}

export function useRemoveAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.accounts.remove(id),
    onSuccess: (_d, id) => {
      qc.setQueryData<Account[]>(["accounts"], (list) => list?.filter((a) => a.id !== id));
      invalidateAccountData(qc);
    },
  });
}
