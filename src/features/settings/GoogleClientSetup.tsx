import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { api, errorMessage, isTauri } from "@/lib/ipc";
import type { GoogleClientInfo } from "@/lib/types";
import { Button, Field, TextInput } from "@/components/ui";
import { ErrorNote } from "./controls";

const CREDENTIALS_URL = "https://console.cloud.google.com/apis/credentials";

export async function openExternal(url: string) {
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * Asks for the user's own Google Cloud OAuth client ("Desktop app"). Snail signs in to Google
 * with it; nothing else is needed from Google.
 */
export function GoogleClientSetup({
  current,
  onSaved,
  onCancel,
}: {
  current: GoogleClientInfo | null;
  onSaved: (info: GoogleClientInfo) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const idLooksRight = clientId.trim().endsWith(".apps.googleusercontent.com");

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const info = await api.accounts.setGoogleClient(clientId.trim(), secret.trim() || null);
      qc.setQueryData(["google-client"], info);
      onSaved(info);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4" data-testid="google-client-setup">
      <div className="space-y-1">
        <h3 className="text-[14px] font-semibold">{current ? "Change the Google OAuth client" : "Connect Snail to Google"}</h3>
        <p className="text-[12.5px] text-muted">
          Snail signs in to Google with an OAuth client that you own, so your mail and calendars go straight from
          Google to this Mac. You set it up once.
        </p>
      </div>

      <ol className="space-y-2 rounded-lg border border-line bg-sunken p-4 text-[12.5px] text-fg">
        {[
          <>
            In Google Cloud Console, create a project (or pick one) and enable the <b>Gmail API</b> and the{" "}
            <b>Google Calendar API</b>.
          </>,
          <>
            Set up the <b>OAuth consent screen</b>. With Google Workspace, choose <b>Internal</b> so sign-ins never
            expire.
          </>,
          <>
            Under <b>Credentials</b>, create an <b>OAuth client ID</b> of type <b>Desktop app</b>.
          </>,
          <>Copy its client ID and client secret into the fields below.</>,
        ].map((step, i) => (
          <li key={i} className="flex gap-2.5">
            <span className="mt-px inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-accent-fg">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 pl-[26px]">
          <Button type="button" size="sm" onClick={() => openExternal(CREDENTIALS_URL)}>
            <ExternalLink className="size-3.5" />
            Open Google Cloud Console
          </Button>
          <span className="text-[11.5px] text-muted">
            Step-by-step guide: <code className="selectable">docs/google-oauth-setup.md</code> in the Snail folder.
          </span>
        </li>
      </ol>

      <div className="grid gap-3">
        <Field
          label="Client ID"
          hint={
            clientId && !idLooksRight
              ? "Client IDs end in .apps.googleusercontent.com"
              : current
                ? `Currently ${current.clientId}`
                : undefined
          }
        >
          <TextInput
            autoFocus
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="1234567890-abc.apps.googleusercontent.com"
            spellCheck={false}
            autoComplete="off"
            data-testid="google-client-id"
          />
        </Field>
        <Field
          label="Client secret"
          hint="Google issues one for desktop apps too. It is stored on this Mac only."
        >
          <TextInput
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="GOCSPX-…"
            spellCheck={false}
            autoComplete="off"
            data-testid="google-client-secret"
          />
        </Field>
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" busy={busy} disabled={!clientId.trim()}>
          Save client
        </Button>
      </div>
    </form>
  );
}
