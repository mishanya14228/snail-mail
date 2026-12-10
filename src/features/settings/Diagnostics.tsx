import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BadgeCheck, Bell, KeyRound, Mail, MonitorSmartphone, XCircle } from "lucide-react";
import { api, errorMessage, isTauri } from "@/lib/ipc";
import { OPEN_EVENT, MAILTO_EVENT } from "@/lib/events";
import type { KeychainCheck, OpenTarget } from "@/lib/types";
import { Button } from "@/components/ui";
import { MessageFrame } from "@/components/MessageFrame";
import { SAMPLE_EMAIL_HTML } from "./sampleEmail";

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-elevated p-4">
      <h3 className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold">
        <span className="text-muted">{icon}</span>
        {title}
      </h3>
      <div className="space-y-2 text-[12.5px] text-muted">{children}</div>
    </section>
  );
}

function Status({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <div className={`flex items-center gap-1.5 font-medium ${ok ? "text-success" : "text-danger"}`}>
      {ok ? <BadgeCheck className="size-4" /> : <XCircle className="size-4" />}
      {children}
    </div>
  );
}

/** Platform checks: notifications and their clicks, Keychain, Dock badge, window focus, email rendering. */
export function Diagnostics() {
  const info = useQuery({ queryKey: ["platform-info"], queryFn: api.platform.info });
  const [sentId, setSentId] = useState<number | null>(null);
  const [clicked, setClicked] = useState<number | null>(null);
  const [keychain, setKeychain] = useState<KeychainCheck | null>(null);
  const [keychainBusy, setKeychainBusy] = useState(false);
  const [focusCount, setFocusCount] = useState(0);
  const [mailto, setMailto] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri) return;
    const cleanups: Array<() => void> = [];
    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      cleanups.push(
        await listen<OpenTarget>(OPEN_EVENT, (e) => {
          if (e.payload.kind === "test") setClicked(e.payload.id);
        }),
        await listen<string>(MAILTO_EVENT, (e) => setMailto(e.payload)),
        await getCurrentWindow().onFocusChanged(({ payload }) => {
          if (payload) setFocusCount((n) => n + 1);
        }),
      );
    })();
    return () => cleanups.forEach((c) => c());
  }, []);

  const run = async <T,>(f: () => Promise<T>) => {
    setError(null);
    try {
      return await f();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="space-y-4">
      {error && <div className="rounded-md bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{error}</div>}

      <Section icon={<MonitorSmartphone className="size-4" />} title="This build">
        {info.data ? (
          <dl className="grid grid-cols-[120px_1fr] gap-y-1">
            <dt>Version</dt>
            <dd className="selectable text-fg">{info.data.version}</dd>
            <dt>Mode</dt>
            <dd className="text-fg">{info.data.dev ? "Development (tauri dev)" : "Bundled app"}</dd>
            <dt>Data folder</dt>
            <dd className="selectable break-all text-fg">{info.data.dataDir}</dd>
            <dt>Secrets stored in</dt>
            <dd className="text-fg">{info.data.secretStore === "keychain" ? "macOS Keychain" : "Local file (development)"}</dd>
          </dl>
        ) : (
          <div>Loading…</div>
        )}
      </Section>

      <Section icon={<Bell className="size-4" />} title="Notifications">
        <p>Sends a notification. Click it in Notification Center to check that clicks reach Snail.</p>
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={() => run(async () => setSentId(await api.platform.testNotification()))}>
            Send test notification
          </Button>
          {sentId !== null && clicked === null && <span>Sent. Waiting for a click…</span>}
          {clicked !== null && <Status ok>Click received — notifications open the right item.</Status>}
        </div>
      </Section>

      <Section icon={<KeyRound className="size-4" />} title="Keychain">
        <p>
          Writes a test entry to the macOS Keychain and reads back the one an earlier run left. Run it once, rebuild
          the app, and run it again: the second run should find the earlier value without a password prompt.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            busy={keychainBusy}
            onClick={() =>
              run(async () => {
                setKeychainBusy(true);
                try {
                  setKeychain(await api.platform.testKeychain());
                } finally {
                  setKeychainBusy(false);
                }
              })
            }
          >
            Test Keychain
          </Button>
          {keychain &&
            (keychain.ok ? (
              <Status ok>
                Keychain works.{" "}
                {keychain.foundPrevious
                  ? `Found the value from an earlier run (${keychain.previousWrittenAt}).`
                  : "No earlier value yet; run again after a rebuild."}
              </Status>
            ) : (
              <Status ok={false}>{keychain.error ?? "Keychain access failed"}</Status>
            ))}
        </div>
      </Section>

      <Section icon={<BadgeCheck className="size-4" />} title="Dock badge, background and focus">
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => run(() => api.platform.setBadge(3))}>
            Show badge “3”
          </Button>
          <Button size="sm" variant="ghost" onClick={() => run(() => api.platform.setBadge(0))}>
            Clear badge
          </Button>
        </div>
        <p>
          Close the window with ⌘W: Snail keeps running in the menu bar. Click the Dock icon or the menu-bar snail to
          bring it back. ⌘Q quits.
        </p>
        <p>
          Window focus events received: <span className="font-semibold text-fg">{focusCount}</span> — switch to
          another app and back; the count should go up each time.
        </p>
      </Section>

      <Section icon={<Mail className="size-4" />} title="Email rendering">
        <p>The message below is rendered exactly like real mail. Check each line, then click both links.</p>
        {mailto && <Status ok>mailto link reached Snail: {mailto}</Status>}
        <div className="rounded-md border border-line">
          <MessageFrame html={SAMPLE_EMAIL_HTML} title="Sample email" />
        </div>
      </Section>
    </div>
  );
}
