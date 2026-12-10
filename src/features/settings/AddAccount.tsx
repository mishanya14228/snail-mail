import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowLeft, CalendarDays, CheckCircle2, ChevronRight, Mail, Server, XCircle } from "lucide-react";
import { api, errorKind, errorMessage } from "@/lib/ipc";
import type { Account, ConnectionTest, ImapAccountInput, Security, ServerGuess, ServerSettings } from "@/lib/types";
import { Button, Field, Spinner, TextInput } from "@/components/ui";
import { invalidateAccountData, useAccountsUi, useGoogleClient } from "./accountQueries";
import { ErrorNote, InfoNote, Select } from "./controls";
import { GoogleClientSetup } from "./GoogleClientSetup";

/** Settings → Accounts → Add account: pick a provider, then sign in or enter server details. */
export function AddAccount({ firstAccount }: { firstAccount: boolean }) {
  const adding = useAccountsUi((s) => s.adding);
  const reconnect = useAccountsUi((s) => s.reconnect);
  const startAdd = useAccountsUi((s) => s.startAdd);
  const finishAdd = useAccountsUi((s) => s.finishAdd);

  const onChooser = adding === "choose" || adding === null;
  const back = () => {
    if (onChooser || reconnect) finishAdd();
    else startAdd("choose");
  };
  const showBack = !(firstAccount && onChooser);
  const title = reconnect ? `Update ${reconnect.email}` : firstAccount && onChooser ? "Add your first account" : "Add account";

  return (
    <div className="space-y-5" data-testid="add-account">
      <div className="flex items-center gap-2">
        {showBack && (
          <Button variant="ghost" size="sm" onClick={back} aria-label="Back" className="-ml-2">
            <ArrowLeft className="size-4" />
            {onChooser || reconnect ? "Accounts" : "Back"}
          </Button>
        )}
        <h2 className="text-[15px] font-semibold">{title}</h2>
      </div>
      {onChooser && <ProviderChoice />}
      {adding === "google" && <GoogleSignIn />}
      {adding === "imap" && <ImapSetup key={reconnect?.id ?? "new"} reconnect={reconnect} />}
    </div>
  );
}

function ProviderChoice() {
  const startAdd = useAccountsUi((s) => s.startAdd);
  const card =
    "group flex w-full items-center gap-4 rounded-lg border border-line bg-elevated p-4 text-left transition-colors hover:border-accent/60 hover:bg-hover";
  return (
    <div className="grid gap-3">
      <button type="button" className={card} onClick={() => startAdd("google")} data-testid="add-google">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <CalendarDays className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-semibold">Google</span>
          <span className="block text-[12.5px] text-muted">Gmail or Google Workspace. Mail and all your calendars.</span>
        </span>
        <ChevronRight className="size-4 text-faint group-hover:text-muted" />
      </button>
      <button type="button" className={card} onClick={() => startAdd("imap")} data-testid="add-imap">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-hover text-muted">
          <Server className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-semibold">Other email (IMAP)</span>
          <span className="block text-[12.5px] text-muted">
            Any provider with IMAP and SMTP, such as Fastmail, iCloud or your company's server. Mail only.
          </span>
        </span>
        <ChevronRight className="size-4 text-faint group-hover:text-muted" />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Google

/** Waits for a browser sign-in started with `start`; Cancel aborts it in the backend. */
export function useBrowserSignIn() {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);
  const waitingRef = useRef(false);

  useEffect(
    () => () => {
      // Leaving the screen abandons a sign-in still in progress.
      if (waitingRef.current) void api.accounts.cancelAuth();
    },
    [],
  );

  const run = async (start: () => Promise<Account>): Promise<Account | null> => {
    cancelled.current = false;
    waitingRef.current = true;
    setError(null);
    setWaiting(true);
    try {
      return await start();
    } catch (e) {
      if (!cancelled.current && errorKind(e) !== "cancelled") setError(errorMessage(e));
      return null;
    } finally {
      waitingRef.current = false;
      setWaiting(false);
    }
  };

  const cancel = () => {
    cancelled.current = true;
    void api.accounts.cancelAuth();
  };

  return { waiting, error, run, cancel };
}

export function WaitingForBrowser({ onCancel, compact }: { onCancel: () => void; compact?: boolean }) {
  return (
    <div
      className={clsx("flex items-center gap-3", !compact && "rounded-lg border border-line bg-sunken p-4")}
      data-testid="google-waiting"
      aria-live="polite"
    >
      <Spinner className="size-5 text-accent" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">Finish signing in in your browser…</div>
        {!compact && (
          <div className="text-[12px] text-muted">
            Choose your Google account and allow access to mail and calendars. Snail continues on its own.
          </div>
        )}
      </div>
      <Button size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function GoogleSignIn() {
  const qc = useQueryClient();
  const client = useGoogleClient();
  const finishAdd = useAccountsUi((s) => s.finishAdd);
  const [editingClient, setEditingClient] = useState(false);
  const signIn = useBrowserSignIn();

  if (client.isLoading) {
    return (
      <div className="flex justify-center py-10 text-muted">
        <Spinner />
      </div>
    );
  }

  if (!client.data || editingClient) {
    return (
      <GoogleClientSetup
        current={client.data ?? null}
        onSaved={() => setEditingClient(false)}
        onCancel={client.data ? () => setEditingClient(false) : undefined}
      />
    );
  }

  const start = async () => {
    const account = await signIn.run(() => api.accounts.addGoogle());
    if (account) {
      invalidateAccountData(qc);
      finishAdd(account.id);
    }
  };

  return (
    <div className="space-y-4" data-testid="google-sign-in">
      <p className="text-[12.5px] text-muted">
        Snail opens Google's sign-in page in your browser. Mail is read over IMAP and calendars through the Google
        Calendar API, both directly from this Mac.
      </p>
      {signIn.waiting ? (
        <WaitingForBrowser onCancel={signIn.cancel} />
      ) : (
        <Button variant="primary" onClick={start} data-testid="google-sign-in-button">
          <Mail className="size-4" />
          Sign in with Google
        </Button>
      )}
      {signIn.error && <ErrorNote testId="google-error">{signIn.error}</ErrorNote>}
      <div className="flex items-center gap-2 border-t border-line pt-3 text-[12px] text-muted">
        <span className="min-w-0 truncate">
          OAuth client <span className="selectable font-mono text-[11.5px]">{shortClientId(client.data.clientId)}</span>
        </span>
        <Button size="sm" variant="ghost" onClick={() => setEditingClient(true)} disabled={signIn.waiting}>
          Change
        </Button>
      </div>
    </div>
  );
}

export function shortClientId(id: string): string {
  const base = id.replace(/\.apps\.googleusercontent\.com$/, "");
  return base.length > 28 ? `${base.slice(0, 12)}…${base.slice(-10)}` : base;
}

// ---------------------------------------------------------------------------------------------
// IMAP

const DEFAULT_PORTS: Record<"imap" | "smtp", Record<Security, number>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 25 },
};

function emptyServer(kind: "imap" | "smtp"): ServerSettings {
  return { host: "", port: DEFAULT_PORTS[kind].tls, security: "tls", username: "" };
}

function ServerFields({
  kind,
  value,
  onChange,
}: {
  kind: "imap" | "smtp";
  value: ServerSettings;
  onChange: (v: ServerSettings) => void;
}) {
  const label = kind === "imap" ? "Incoming mail (IMAP)" : "Outgoing mail (SMTP)";
  const setSecurity = (security: Security) => {
    // Follow the port along when it still has the previous mode's default.
    const port = value.port === DEFAULT_PORTS[kind][value.security] ? DEFAULT_PORTS[kind][security] : value.port;
    onChange({ ...value, security, port });
  };
  return (
    <fieldset className="space-y-3 rounded-lg border border-line bg-elevated p-4" data-testid={`${kind}-fields`}>
      <legend className="px-1 text-[12.5px] font-semibold text-fg">{label}</legend>
      <div className="grid grid-cols-[1fr_88px] gap-3">
        <Field label="Server">
          <TextInput
            value={value.host}
            onChange={(e) => onChange({ ...value, host: e.target.value })}
            spellCheck={false}
            autoComplete="off"
            aria-label={`${kind.toUpperCase()} server`}
          />
        </Field>
        <Field label="Port">
          <TextInput
            inputMode="numeric"
            value={String(value.port || "")}
            onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, "")) || 0 })}
            aria-label={`${kind.toUpperCase()} port`}
          />
        </Field>
      </div>
      <div className="grid grid-cols-[1fr_150px] gap-3">
        <Field label="User name">
          <TextInput
            value={value.username}
            onChange={(e) => onChange({ ...value, username: e.target.value })}
            spellCheck={false}
            autoComplete="off"
            aria-label={`${kind.toUpperCase()} user name`}
          />
        </Field>
        <Field label="Security">
          <Select
            value={value.security}
            onChange={(v) => setSecurity(v as Security)}
            label={`${kind.toUpperCase()} security`}
            className="w-full"
          >
            <option value="tls">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
            <option value="none">None</option>
          </Select>
        </Field>
      </div>
      {value.security === "none" && (
        <InfoNote tone="warning">Without encryption your password and mail travel the network readable by anyone.</InfoNote>
      )}
    </fieldset>
  );
}

function TestResult({ result }: { result: ConnectionTest }) {
  const line = (ok: boolean, label: string, error: string | null) => (
    <div className={clsx("flex items-start gap-1.5", ok ? "text-success" : "text-danger")}>
      {ok ? <CheckCircle2 className="mt-px size-4 shrink-0" /> : <XCircle className="mt-px size-4 shrink-0" />}
      <span className="selectable">
        <span className="font-medium">{label}:</span> {ok ? "connected and signed in" : error ?? "failed"}
      </span>
    </div>
  );
  return (
    <div className="space-y-1 rounded-md border border-line bg-sunken px-3 py-2 text-[12.5px]" data-testid="imap-test-result">
      {line(result.imapOk, "IMAP", result.imapError)}
      {line(result.smtpOk, "SMTP", result.smtpError)}
    </div>
  );
}

function ImapSetup({ reconnect }: { reconnect: Account | null }) {
  const qc = useQueryClient();
  const startAdd = useAccountsUi((s) => s.startAdd);
  const finishAdd = useAccountsUi((s) => s.finishAdd);

  const [step, setStep] = useState<"identity" | "servers">(reconnect ? "servers" : "identity");
  const [email, setEmail] = useState(reconnect?.email ?? "");
  const [name, setName] = useState(reconnect?.name ?? "");
  const [guess, setGuess] = useState<ServerGuess | null>(null);
  const [imap, setImap] = useState<ServerSettings>(reconnect?.imap ?? emptyServer("imap"));
  const [smtp, setSmtp] = useState<ServerSettings>(reconnect?.smtp ?? emptyServer("smtp"));
  const [password, setPassword] = useState("");
  const [separateSmtp, setSeparateSmtp] = useState(false);
  const [smtpPassword, setSmtpPassword] = useState("");
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [busy, setBusy] = useState<"detect" | "test" | "add" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const domain = email.includes("@") ? email.split("@").pop()!.trim().toLowerCase() : "";
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const detect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validEmail) {
      setError("Enter a valid email address");
      return;
    }
    setError(null);
    setBusy("detect");
    try {
      const g = await api.accounts.detectImap(email.trim());
      setGuess(g);
      setImap(g.imap);
      setSmtp(g.smtp);
      setStep("servers");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const input = (): ImapAccountInput => ({
    email: email.trim(),
    name: name.trim(),
    imap: { ...imap, host: imap.host.trim(), username: imap.username.trim() },
    smtp: { ...smtp, host: smtp.host.trim(), username: smtp.username.trim() },
    password,
    smtpPassword: separateSmtp && smtpPassword ? smtpPassword : null,
  });

  const complete = !!(imap.host.trim() && imap.port && smtp.host.trim() && smtp.port && password);

  const runTest = async () => {
    setError(null);
    setTest(null);
    setBusy("test");
    try {
      setTest(await api.accounts.testImap(input()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!complete) return;
    setError(null);
    setBusy("add");
    try {
      const account = await api.accounts.addImap(input());
      setPassword("");
      setSmtpPassword("");
      invalidateAccountData(qc);
      finishAdd(account.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  if (step === "identity") {
    return (
      <form onSubmit={detect} className="space-y-4" data-testid="imap-identity">
        <div className="grid gap-3">
          <Field label="Email address">
            <TextInput
              autoFocus
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              spellCheck={false}
              autoComplete="off"
              data-testid="imap-email"
            />
          </Field>
          <Field label="Your name" hint="Shown to people you send mail to.">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex Morgan" data-testid="imap-name" />
          </Field>
        </div>
        <p className="text-[11.5px] text-faint">
          To find the server settings, Snail looks up {domain ? <b className="text-muted">{domain}</b> : "your domain"} in
          Mozilla's public ISP database. Only the domain is sent.
        </p>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" busy={busy === "detect"} disabled={!email.trim()}>
            Continue
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={add} className="space-y-4" data-testid="imap-servers">
      {reconnect ? (
        <p className="text-[12.5px] text-muted">
          Enter the password again, or correct the server settings. Mail already on this Mac is kept.
        </p>
      ) : (
        <div className="flex items-center justify-between gap-3 text-[12.5px]">
          <div className="min-w-0">
            <div className="truncate font-medium">{name.trim() ? `${name.trim()} <${email.trim()}>` : email.trim()}</div>
            <div className="text-muted" data-testid="imap-source">
              {guess?.source === "ispdb"
                ? `Settings for ${domain} found in Mozilla's ISP database.`
                : `Settings guessed from ${domain}. Check them against your provider's help pages.`}
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => setStep("identity")}>
            Edit
          </Button>
        </div>
      )}

      {guess?.googleHosted && (
        <InfoNote tone="warning">
          <div className="flex items-center justify-between gap-3">
            <span>
              This address is hosted by Google. Signing in with Google adds your calendars too and needs no app
              password.
            </span>
            <Button type="button" size="sm" onClick={() => startAdd("google")}>
              Use Google sign-in
            </Button>
          </div>
        </InfoNote>
      )}

      <ServerFields kind="imap" value={imap} onChange={(v) => {
          setImap(v);
          setTest(null);
        }} />
      <ServerFields kind="smtp" value={smtp} onChange={(v) => {
          setSmtp(v);
          setTest(null);
        }} />

      <div className="space-y-3 rounded-lg border border-line bg-elevated p-4">
        <Field label="Password" hint="Some providers need an app-specific password here. It is stored only on this Mac, in its secure store.">
          <TextInput
            autoFocus={!!reconnect}
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setTest(null);
            }}
            autoComplete="off"
            data-testid="imap-password"
          />
        </Field>
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          <input
            type="checkbox"
            checked={separateSmtp}
            onChange={(e) => setSeparateSmtp(e.target.checked)}
            className="size-3.5 accent-[var(--accent)]"
          />
          Outgoing mail uses a different password
        </label>
        {separateSmtp && (
          <Field label="SMTP password">
            <TextInput
              type="password"
              value={smtpPassword}
              onChange={(e) => {
                setSmtpPassword(e.target.value);
                setTest(null);
              }}
              autoComplete="off"
              data-testid="smtp-password"
            />
          </Field>
        )}
      </div>

      {test && <TestResult result={test} />}
      {error && <ErrorNote testId="imap-error">{error}</ErrorNote>}

      <div className="flex justify-end gap-2">
        <Button type="button" onClick={runTest} busy={busy === "test"} disabled={!complete || busy !== null}>
          Test connection
        </Button>
        <Button type="submit" variant="primary" busy={busy === "add"} disabled={!complete || busy !== null}>
          {reconnect ? "Save" : "Add account"}
        </Button>
      </div>
    </form>
  );
}
