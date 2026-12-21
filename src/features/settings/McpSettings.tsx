// Settings › MCP: the built-in MCP server that lets AI apps (Claude Code, Claude Desktop) read
// mail and calendars through Snail, with a level per tool and a log of what they did.

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { useAccounts } from "@/lib/queries";
import type { McpActivity, McpLevel, McpResult, McpSettings as Settings, McpStatus, McpTool } from "@/lib/types";
import { Button, Spinner, Toggle } from "@/components/ui";
import { ErrorNote, Segmented, SettingsGroup, SettingsRow } from "./controls";

const LEVELS: { value: McpLevel; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
];

function useMcpSettings() {
  return useQuery({ queryKey: ["mcpSettings"], queryFn: api.mcp.settings, staleTime: Infinity });
}

/** Saves one change at a time, showing it at once; the status follows the saved settings. */
function useSaveMcpSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["mcpSettings"],
    scope: { id: "mcpSettings" },
    mutationFn: (s: Settings) => api.mcp.saveSettings(s),
    onMutate: async (s) => {
      await qc.cancelQueries({ queryKey: ["mcpSettings"] });
      qc.setQueryData(["mcpSettings"], s);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ["mcpSettings"] }) <= 1) qc.invalidateQueries({ queryKey: ["mcpSettings"] });
      qc.invalidateQueries({ queryKey: ["mcpStatus"] });
    },
  });
}

/** "just now", "2 min ago", "3 h ago", "Yesterday", "Dec 14". */
export function ago(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts * 1000);
  if (diff < 60_000) return "just now";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const d = new Date(ts * 1000);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `${Math.floor(diff / 3600_000)} h ago`;
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A word safe to paste into a shell, quoted only when it needs it. */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function McpSettings() {
  const qc = useQueryClient();
  const { data: settings, isLoading, error } = useMcpSettings();
  const { data: tools = [] } = useQuery({ queryKey: ["mcpTools"], queryFn: api.mcp.tools, staleTime: Infinity });
  const { data: status } = useQuery({ queryKey: ["mcpStatus"], queryFn: api.mcp.status, refetchInterval: 3000 });
  const { data: accounts = [] } = useAccounts();
  const save = useSaveMcpSettings();

  if (isLoading) {
    return (
      <div className="flex justify-center py-16 text-muted">
        <Spinner />
      </div>
    );
  }
  if (!settings) return <ErrorNote>Could not load MCP settings{error ? `: ${errorMessage(error)}` : ""}.</ErrorNote>;

  const latest = () => qc.getQueryData<Settings>(["mcpSettings"]) ?? settings;
  const update = (patch: Partial<Settings>) => save.mutate({ ...latest(), ...patch });
  const setLevel = (id: string, level: McpLevel) => update({ levels: { ...latest().levels, [id]: level } });
  const setShared = (accountId: string, shared: boolean) => {
    const hidden = latest().hiddenAccounts.filter((a) => a !== accountId);
    update({ hiddenAccounts: shared ? hidden : [...hidden, accountId] });
  };
  const resetLevels = () => update({ levels: Object.fromEntries(tools.map((t) => [t.id, t.defaultLevel])) });

  return (
    <div className="space-y-8" data-testid="mcp-settings">
      <SettingsGroup
        title="MCP server"
        description="Lets Claude and other AI apps on this Mac read your mail and calendar through Snail, with the tools you allow below."
      >
        <SettingsRow label="Enable MCP server" description="Apps can connect only while Snail is running.">
          <Toggle label="Enable MCP server" checked={settings.enabled} onChange={(v) => update({ enabled: v })} />
        </SettingsRow>
        <ServerStatus status={status} enabled={settings.enabled} />
      </SettingsGroup>

      <div
        className={clsx("space-y-8 transition-opacity", !settings.enabled && "pointer-events-none opacity-45")}
        aria-disabled={!settings.enabled}
        inert={!settings.enabled}
      >
        <SettingsGroup title="Accounts" description="Apps see mail and calendars of these accounts only.">
          {accounts.map((a) => (
            <SettingsRow key={a.id} label={a.email}>
              <Toggle
                label={`Share ${a.email}`}
                checked={!settings.hiddenAccounts.includes(a.id)}
                onChange={(v) => setShared(a.id, v)}
              />
            </SettingsRow>
          ))}
          {accounts.length === 0 && <div className="px-4 py-3 text-[12.5px] text-muted">No accounts yet.</div>}
        </SettingsGroup>

        <ToolLevels tools={tools} levels={settings.levels} onChange={setLevel} onReset={resetLevels} />
        <ConnectApp status={status} />
        <Activity />
      </div>
    </div>
  );
}

function ServerStatus({ status, enabled }: { status: McpStatus | undefined; enabled: boolean }) {
  if (enabled && status?.error) {
    return (
      <div className="px-4 py-3">
        <ErrorNote testId="mcp-error">The server could not start: {status.error}</ErrorNote>
      </div>
    );
  }
  const running = enabled && !!status?.running;
  const clients = running ? (status?.clients ?? []) : [];
  const n = clients.length;
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-3" data-testid="mcp-status">
      <span className={clsx("size-2 rounded-full", running ? "bg-success" : "bg-faint")} aria-hidden />
      <span className="text-[13px] font-medium">
        {!enabled
          ? "Off · apps can’t see Snail’s tools"
          : !running
            ? "Starting…"
            : n === 0
              ? "Running · no apps connected"
              : `Running · ${n} app${n === 1 ? "" : "s"} connected`}
      </span>
      {clients.map((c) => (
        <span key={c.id} className="inline-flex h-6 items-center rounded-full bg-hover px-2.5 text-[12px] text-fg/80">
          {c.name}
          {c.lastCallAt ? ` · last call ${ago(c.lastCallAt)}` : " · connected"}
        </span>
      ))}
    </div>
  );
}

function ToolLevels({
  tools,
  levels,
  onChange,
  onReset,
}: {
  tools: McpTool[];
  levels: Record<string, McpLevel>;
  onChange: (id: string, level: McpLevel) => void;
  onReset: () => void;
}) {
  const groups = useMemo(() => {
    const out: { title: string; tools: McpTool[] }[] = [];
    for (const t of tools) {
      const g = out.find((x) => x.title === t.group);
      if (g) g.tools.push(t);
      else out.push({ title: t.group, tools: [t] });
    }
    return out;
  }, [tools]);

  return (
    <SettingsGroup
      title="Tools"
      description="Off hides a tool from apps. Ask shows a prompt in Snail each time it is used."
      action={
        <Button size="sm" variant="ghost" onClick={onReset}>
          Reset to defaults
        </Button>
      }
      testId="mcp-tools"
    >
      {groups.map((g) => (
        <div key={g.title} className="divide-y divide-line">
          <div className="bg-sunken px-4 pb-1.5 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
            {g.title}
          </div>
          {g.tools.map((t) => {
            const level = levels[t.id] ?? t.defaultLevel;
            return (
              <div
                key={t.id}
                className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3"
                data-tool={t.id}
              >
                <div className="min-w-0 flex-[1_1_280px]">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[13px] text-fg">{t.name}</span>
                    <code className="font-mono text-[11px] text-muted">{t.id}</code>
                  </div>
                  <div className="mt-0.5 text-[12px] text-muted">{t.description}</div>
                  {t.id === "send_message" && level === "allow" && (
                    <div
                      className="mt-1.5 flex items-center gap-1.5 text-[12px] text-danger"
                      data-testid="mcp-send-warning"
                    >
                      <AlertTriangle className="size-3.5" aria-hidden />
                      Apps can send mail from your accounts without asking you.
                    </div>
                  )}
                </div>
                <Segmented label={t.name} value={level} options={LEVELS} onChange={(v) => onChange(t.id, v)} />
              </div>
            );
          })}
        </div>
      ))}
    </SettingsGroup>
  );
}

type ClientKind = "code" | "desktop" | "ssh";

function ConnectApp({ status }: { status: McpStatus | undefined }) {
  const [kind, setKind] = useState<ClientKind>("code");
  const [copied, setCopied] = useState(false);
  const command = status?.command ?? "/Applications/Snail.app/Contents/MacOS/snail";
  const args = status?.args ?? ["mcp"];
  const line = [command, ...args].map(shellQuote).join(" ");

  const options: { id: ClientKind; label: string; hint: string; code: string }[] = [
    {
      id: "code",
      label: "Claude Code",
      hint: "Run once in Terminal. Claude Code then starts Snail’s server in every session.",
      code: `claude mcp add --scope user snail -- ${line}`,
    },
    {
      id: "desktop",
      label: "Claude Desktop",
      hint: "Add this to ~/Library/Application Support/Claude/claude_desktop_config.json, then restart Claude.",
      code: JSON.stringify({ mcpServers: { snail: { command, args } } }, null, 2),
    },
    {
      id: "ssh",
      label: "Another machine (SSH)",
      hint: "On a server that can reach this Mac over SSH, for example over Tailscale. Replace my-mac with this Mac’s SSH host. The Mac must be awake.",
      code: `claude mcp add --scope user snail -- ssh my-mac ${line}`,
    },
  ];
  const current = options.find((o) => o.id === kind)!;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <SettingsGroup
      title="Connect an app"
      description="Snail’s MCP server is a program inside Snail.app; the app starts it when it needs it."
    >
      <div>
        <div role="tablist" aria-label="App to connect" className="flex flex-wrap gap-1 border-b border-line px-3 pt-2">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="tab"
              aria-selected={o.id === kind}
              onClick={() => {
                setKind(o.id);
                setCopied(false);
              }}
              className={clsx(
                "-mb-px h-8 border-b-2 px-3 text-[12.5px]",
                o.id === kind ? "border-accent font-medium text-accent" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="space-y-2.5 px-4 py-3.5" role="tabpanel">
          <p className="text-[12px] text-muted">{current.hint}</p>
          <div className="flex items-start gap-2.5 rounded-md border border-line bg-sunken px-3 py-2.5">
            <pre
              className="selectable min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-[12px] leading-[1.55] text-fg"
              data-testid="mcp-snippet"
            >
              {current.code}
            </pre>
            <Button size="sm" onClick={copy} aria-label={`Copy ${current.label} setup`}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      </div>
    </SettingsGroup>
  );
}

const RESULT: Record<McpResult, { label: string; cls: string }> = {
  allowed: { label: "Allowed", cls: "bg-success/10 text-success" },
  askedAllowed: { label: "Asked · allowed", cls: "bg-warning/10 text-warning" },
  denied: { label: "Denied", cls: "bg-danger/10 text-danger" },
  blocked: { label: "Blocked · tool is off", cls: "bg-hover text-muted" },
  failed: { label: "Failed", cls: "bg-danger/10 text-danger" },
};

function Activity() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ["mcpActivity"], queryFn: api.mcp.activity, refetchInterval: 5000 });
  const clear = async () => {
    await api.mcp.clearActivity();
    qc.setQueryData<McpActivity[]>(["mcpActivity"], []);
  };
  const shown = data.slice(0, 20);
  return (
    <SettingsGroup
      title="Recent activity"
      description="The last calls apps made. Kept on this Mac for 7 days."
      action={
        <Button size="sm" variant="ghost" onClick={clear} disabled={data.length === 0}>
          Clear
        </Button>
      }
      testId="mcp-activity"
    >
      {shown.map((r) => {
        const res = RESULT[r.result] ?? RESULT.failed;
        return (
          <div key={r.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="flex min-w-0 items-baseline gap-3">
              <span className="w-[76px] shrink-0 text-[12px] text-muted">{ago(r.at)}</span>
              <span className="shrink-0 text-[13px] font-medium">{r.tool}</span>
              <span className="truncate text-[12.5px] text-muted">
                {r.client}
                {r.summary ? ` · ${r.summary}` : ""}
              </span>
            </div>
            <span
              className={clsx(
                "inline-flex h-[22px] shrink-0 items-center rounded-full px-2.5 text-[12px] font-medium",
                res.cls,
              )}
            >
              {res.label}
            </span>
          </div>
        );
      })}
      {shown.length === 0 && <div className="px-4 py-3 text-[12.5px] text-muted">No calls yet.</div>}
    </SettingsGroup>
  );
}
