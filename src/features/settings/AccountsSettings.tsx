import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, KeyRound, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { isDownloadingMail, useAccounts } from "@/lib/queries";
import type { Account, ServerSettings } from "@/lib/types";
import { Button, Field, Spinner, TextInput, Toggle } from "@/components/ui";
import {
  ACCOUNT_COLORS,
  invalidateAccountData,
  useAccountsUi,
  useGoogleClient,
  useRemoveAccount,
  useReorderAccounts,
  useUpdateAccount,
} from "./accountQueries";
import { AddAccount, shortClientId, useBrowserSignIn, WaitingForBrowser } from "./AddAccount";
import { describeLastSync, ErrorNote, SettingsGroup, SettingsRow, useConfirm } from "./controls";
import { GoogleClientSetup } from "./GoogleClientSetup";

export function AccountsSettings() {
  const { data: accounts, isLoading } = useAccounts({ watchDownloads: true });
  const adding = useAccountsUi((s) => s.adding);
  const startAdd = useAccountsUi((s) => s.startAdd);
  const [confirmNode, confirm] = useConfirm();

  if (isLoading || !accounts) {
    return (
      <div className="flex justify-center py-16 text-muted">
        <Spinner />
      </div>
    );
  }

  if (adding || accounts.length === 0) {
    return <AddAccount firstAccount={accounts.length === 0} />;
  }

  const hasGoogle = accounts.some((a) => a.kind === "google");

  return (
    <div className="space-y-8">
      <SettingsGroup
        title="Accounts"
        description="Mail from every account appears in the unified mailboxes; Google calendars appear in Calendar."
        action={
          <Button size="sm" variant="primary" onClick={() => startAdd()} data-testid="add-account-button">
            <Plus className="size-3.5" />
            Add account
          </Button>
        }
        testId="account-list"
      >
        {accounts.map((a, i) => (
          <AccountItem key={a.id} account={a} index={i} accounts={accounts} confirm={confirm} />
        ))}
      </SettingsGroup>
      {hasGoogle && <GoogleClientGroup />}
      {confirmNode}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One account

function StatusLine({ account }: { account: Account }) {
  switch (account.status) {
    case "syncing":
      return (
        <span className="inline-flex items-center gap-1.5 text-muted" data-testid="account-status">
          <Spinner className="size-3" />
          Syncing…
        </span>
      );
    case "needsAuth":
      return (
        <span
          className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 font-medium text-warning"
          data-testid="account-status"
        >
          <KeyRound className="size-3" />
          Needs sign-in
        </span>
      );
    case "error":
      return (
        <span
          className="inline-flex items-center gap-1 rounded-full bg-danger/10 px-2 py-0.5 font-medium text-danger"
          title={account.statusMessage ?? undefined}
          data-testid="account-status"
        >
          <AlertTriangle className="size-3" />
          Sync problem
        </span>
      );
    default:
      return (
        <span className="text-faint" data-testid="account-status">
          {describeLastSync(account.lastSyncAt)}
        </span>
      );
  }
}

function AccountItem({
  account,
  index,
  accounts,
  confirm,
}: {
  account: Account;
  index: number;
  accounts: Account[];
  confirm: ReturnType<typeof useConfirm>[1];
}) {
  const expanded = useAccountsUi((s) => s.expanded === account.id);
  const setExpanded = useAccountsUi((s) => s.setExpanded);
  const startReconnect = useAccountsUi((s) => s.startReconnect);
  const qc = useQueryClient();
  const reauth = useBrowserSignIn();

  const signInAgain = async () => {
    if (account.kind === "imap") {
      startReconnect(account);
      return;
    }
    const updated = await reauth.run(() => api.accounts.reauth(account.id));
    if (updated) invalidateAccountData(qc);
  };

  const detailsId = `account-details-${account.id}`;

  return (
    <div data-testid="account-item" data-account-id={account.id}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(expanded ? null : account.id)}
          data-testid="account-toggle"
        >
          <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: account.color }} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[13px] font-medium text-fg">{account.name || account.email}</span>
              <span className="shrink-0 rounded border border-line px-1.5 text-[10.5px] font-medium uppercase tracking-wide text-muted">
                {account.kind === "google" ? "Google" : "IMAP"}
              </span>
            </span>
            <span className="block truncate text-[12px] text-muted">{account.email}</span>
          </span>
          <span className="shrink-0 text-[12px]">
            <StatusLine account={account} />
          </span>
        </button>
        {account.status === "needsAuth" && !reauth.waiting && (
          <Button size="sm" variant="primary" onClick={signInAgain} data-testid="sign-in-again">
            {account.kind === "google" ? "Sign in again" : "Update password"}
          </Button>
        )}
        {/* A second hit area for the same toggle; the row's main button is the accessible one. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => setExpanded(expanded ? null : account.id)}
          className="flex size-6 shrink-0 items-center justify-center"
        >
          <ChevronDown className={clsx("size-4 text-faint transition-transform", expanded && "rotate-180")} />
        </button>
      </div>

      {(reauth.waiting || reauth.error) && (
        <div className="space-y-2 px-4 pb-3">
          {reauth.waiting && <WaitingForBrowser compact onCancel={reauth.cancel} />}
          {reauth.error && <ErrorNote>{reauth.error}</ErrorNote>}
        </div>
      )}

      {expanded && (
        <div id={detailsId} className="border-t border-line bg-sunken/60">
          <AccountDetails account={account} index={index} accounts={accounts} confirm={confirm} />
        </div>
      )}
    </div>
  );
}

function describeServer(s: ServerSettings | null): string {
  if (!s) return "—";
  const sec = s.security === "tls" ? "SSL/TLS" : s.security === "starttls" ? "STARTTLS" : "no encryption";
  return `${s.host}:${s.port} · ${sec}`;
}

/** A text field saved when it loses focus (or on Enter for single-line fields). */
function useDraftField(value: string, save: (v: string) => void) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) save(draft);
  };
  return { draft, setDraft, commit };
}

function AccountDetails({
  account,
  index,
  accounts,
  confirm,
}: {
  account: Account;
  index: number;
  accounts: Account[];
  confirm: ReturnType<typeof useConfirm>[1];
}) {
  const update = useUpdateAccount();
  const reorder = useReorderAccounts();
  const remove = useRemoveAccount();
  const startReconnect = useAccountsUi((s) => s.startReconnect);
  const [error, setError] = useState<string | null>(null);

  const patch = (p: Parameters<typeof update.mutate>[0]["patch"]) =>
    update.mutate({ id: account.id, patch: p }, { onError: (e) => setError(errorMessage(e)) });

  const name = useDraftField(account.name, (v) => patch({ name: v.trim() }));
  const signature = useDraftField(account.signature, (v) => patch({ signature: v }));

  const move = (delta: -1 | 1) => {
    const ids = accounts.map((a) => a.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    reorder.mutate(ids, { onError: (e) => setError(errorMessage(e)) });
  };

  const onRemove = async () => {
    const ok = await confirm({
      title: `Remove ${account.email}?`,
      body: (
        <>
          <p>
            Snail deletes this account's downloaded mail, calendars and saved sign-in from this Mac.
          </p>
          <p>Nothing changes on the server: your mail and events stay where they are.</p>
        </>
      ),
      confirm: "Remove account",
      danger: true,
    });
    if (!ok) return;
    remove.mutate(account.id, { onError: (e) => setError(errorMessage(e)) });
  };

  return (
    <div className="space-y-4 px-4 py-4" data-testid="account-details">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" hint="Shown to people you send mail to.">
          <TextInput
            value={name.draft}
            onChange={(e) => name.setDraft(e.target.value)}
            onBlur={name.commit}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            data-testid="account-name"
          />
        </Field>
        <div>
          <span className="mb-1 block text-[12px] font-medium text-muted">Color</span>
          <div role="radiogroup" aria-label="Account color" className="flex h-8 items-center gap-1.5">
            {ACCOUNT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={account.color.toLowerCase() === c}
                aria-label={c}
                onClick={() => patch({ color: c })}
                className={clsx(
                  "size-5 rounded-full ring-offset-2 ring-offset-[var(--sunken)] transition-shadow",
                  account.color.toLowerCase() === c ? "ring-2 ring-fg/60" : "hover:ring-2 hover:ring-line-strong",
                )}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>
      </div>

      <Field label="Signature" hint="Added below new messages and replies from this account.">
        <textarea
          value={signature.draft}
          onChange={(e) => signature.setDraft(e.target.value)}
          onBlur={signature.commit}
          rows={3}
          className="w-full resize-y rounded-md border border-line bg-elevated px-2.5 py-1.5 text-[13px] text-fg placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
          placeholder="No signature"
          data-testid="account-signature"
        />
      </Field>

      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-elevated">
        <SettingsRow label="Notify about new mail" description="Banners for new messages in this account's inbox.">
          <Toggle label="Notify about new mail" checked={account.notifyMail} onChange={(v) => patch({ notifyMail: v })} />
        </SettingsRow>
        <SettingsRow label="Download all mail" description={<MailDownloadNote account={account} />}>
          <Toggle label="Download all mail" checked={account.fullSync} onChange={(v) => patch({ fullSync: v })} />
        </SettingsRow>
        {account.kind === "google" && (
          <SettingsRow label="Show calendars" description="This account's Google calendars appear in Calendar.">
            <Toggle
              label="Show calendars"
              checked={account.calendarEnabled}
              onChange={(v) => patch({ calendarEnabled: v })}
            />
          </SettingsRow>
        )}
        {account.kind === "imap" && (
          <SettingsRow
            label="Servers"
            description={
              <span className="selectable">
                In {describeServer(account.imap)}
                <br />
                Out {describeServer(account.smtp)}
              </span>
            }
          >
            <Button size="sm" onClick={() => startReconnect(account)}>
              Change…
            </Button>
          </SettingsRow>
        )}
      </div>

      {account.status === "error" && account.statusMessage && (
        <ErrorNote>Last sync failed: {account.statusMessage}</ErrorNote>
      )}
      {account.status === "needsAuth" && account.statusMessage && (
        <div className="text-[12px] text-warning">{account.statusMessage}</div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" onClick={() => move(-1)} disabled={index === 0}>
          <ArrowUp className="size-3.5" />
          Move up
        </Button>
        <Button size="sm" variant="ghost" onClick={() => move(1)} disabled={index === accounts.length - 1}>
          <ArrowDown className="size-3.5" />
          Move down
        </Button>
        <div className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          className="text-danger hover:bg-danger/10"
          onClick={onRemove}
          busy={remove.isPending}
          data-testid="remove-account"
        >
          <Trash2 className="size-3.5" />
          Remove account
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Google OAuth client

function GoogleClientGroup() {
  const client = useGoogleClient();
  const [editing, setEditing] = useState(false);

  return (
    <SettingsGroup
      title="Google sign-in"
      description="Your own Google Cloud OAuth client, used whenever you sign in to a Google account."
      testId="google-client-group"
    >
      {editing ? (
        <div className="p-4">
          <GoogleClientSetup current={client.data ?? null} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
        </div>
      ) : (
        <SettingsRow
          label="Google OAuth client"
          description={
            client.data ? (
              <span className="selectable font-mono text-[11.5px]" title={client.data.clientId}>
                {shortClientId(client.data.clientId)}
                {client.data.hasSecret ? " · with secret" : ""}
              </span>
            ) : (
              "Not set up"
            )
          }
        >
          <Button size="sm" onClick={() => setEditing(true)} data-testid="change-google-client">
            {client.data ? "Change…" : "Set up…"}
          </Button>
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}

/** What "Download all mail" does, and how far it has got. */
export function MailDownloadNote({ account }: { account: Account }) {
  if (!account.fullSync) {
    return <>Only recent messages are kept on this Mac; older ones load as you scroll.</>;
  }
  const p = account.mailProgress;
  let status = "All mail is on this Mac.";
  if (p && p.listed < p.total) {
    status = `Listing older messages: ${Math.floor((p.listed / p.total) * 100)}%`;
  } else if (p && p.bodiesPending > 0) {
    status = `Downloading message text: ${p.bodiesPending.toLocaleString()} left`;
  }
  return (
    <>
      Every message is kept on this Mac, for offline reading and search. Large attachments download
      when opened.
      <br />
      <span data-testid="mail-download-status" className={clsx(isDownloadingMail(account) && "text-accent")}>
        {status}
      </span>
    </>
  );
}
