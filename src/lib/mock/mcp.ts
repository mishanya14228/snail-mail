import type { McpActivity, McpAsk, McpDecision, McpSettings, McpStatus, McpTool } from "../types";
import type { Handlers } from "./types";

// Mirrors `TOOLS` in crates/snail-core/src/mcp/tools.rs.
const tools: McpTool[] = [
  {
    id: "list_threads",
    group: "Read mail",
    name: "List conversations",
    description: "Newest conversations in Inbox, Pins or a folder, with sender, subject and date.",
    defaultLevel: "allow",
  },
  {
    id: "search_mail",
    group: "Read mail",
    name: "Search mail",
    description: "Find conversations by words, sender, folder or date.",
    defaultLevel: "allow",
  },
  {
    id: "get_thread",
    group: "Read mail",
    name: "Read a conversation",
    description: "The text of its messages, without quoted replies or remote images.",
    defaultLevel: "allow",
  },
  {
    id: "list_folders",
    group: "Read mail",
    name: "List folders",
    description: "Folder names of each account.",
    defaultLevel: "allow",
  },
  {
    id: "list_events",
    group: "Calendar",
    name: "List events",
    description: "Events of visible calendars between two dates.",
    defaultLevel: "allow",
  },
  {
    id: "search_events",
    group: "Calendar",
    name: "Search events",
    description: "Find events by title.",
    defaultLevel: "allow",
  },
  {
    id: "mark_done",
    group: "Change mail",
    name: "Mark done",
    description: "Archive conversations, or move them back to Inbox.",
    defaultLevel: "ask",
  },
  {
    id: "pin",
    group: "Change mail",
    name: "Pin and unpin",
    description: "Keep conversations on the shelf at the top.",
    defaultLevel: "ask",
  },
  {
    id: "mark_read",
    group: "Change mail",
    name: "Mark read or unread",
    description: "Change whether conversations show as unread.",
    defaultLevel: "allow",
  },
  {
    id: "move_threads",
    group: "Change mail",
    name: "Move to folder",
    description: "Move conversations to another folder of the same account.",
    defaultLevel: "ask",
  },
  {
    id: "trash_threads",
    group: "Change mail",
    name: "Move to Trash",
    description: "Can be undone from Trash.",
    defaultLevel: "ask",
  },
  {
    id: "create_draft",
    group: "Write",
    name: "Create a draft",
    description: "Saves a reply or new message to Drafts in Snail; you send it yourself.",
    defaultLevel: "ask",
  },
  {
    id: "send_message",
    group: "Write",
    name: "Send email",
    description: "Sends right away from one of your accounts.",
    defaultLevel: "off",
  },
];

const defaults = () => Object.fromEntries(tools.map((t) => [t.id, t.defaultLevel]));
const now = () => Math.floor(Date.now() / 1000);

let settings: McpSettings = { enabled: false, hiddenAccounts: [], levels: defaults() };
let activity: McpActivity[] = [
  {
    id: 5,
    at: now() - 120,
    client: "Claude Code",
    tool: "Search mail",
    summary: "“acme”, 4 results",
    result: "allowed",
  },
  {
    id: 4,
    at: now() - 130,
    client: "Claude Code",
    tool: "Read a conversation",
    summary: "Acme rollout: SSO configuration",
    result: "allowed",
  },
  {
    id: 3,
    at: now() - 18 * 60,
    client: "Claude Code",
    tool: "Create a draft",
    summary: "to Lena Fischer <lena.fischer@acme-corp.example> · Re: Acme rollout: SSO configuration",
    result: "askedAllowed",
  },
  {
    id: 2,
    at: now() - 3600,
    client: "Claude Desktop",
    tool: "Move to Trash",
    summary: "3 conversations",
    result: "denied",
  },
  { id: 1, at: now() - 26 * 3600, client: "Claude Code", tool: "Send email", summary: "", result: "blocked" },
];
let asks: McpAsk[] = [];

const sampleAsk = (): McpAsk => ({
  id: `ask-${Date.now()}`,
  client: "Claude Code",
  tool: "create_draft",
  toolName: "Create a draft",
  title: "Claude Code wants to create a draft",
  account: "alex@northwind.dev",
  fields: [
    { label: "From", value: "alex@northwind.dev" },
    { label: "To", value: "Lena Fischer <lena.fischer@acme-corp.example>" },
    { label: "Subject", value: "Re: Acme rollout: SSO configuration" },
  ],
  preview:
    "Hi Lena,\n\nthanks for the metadata file. We'll switch the test tenant on Thursday and send you the sign-in URL once it's live.\n\nAlex",
});

/** Lets e2e tests and screenshot scripts raise an approval prompt. */
export const mcpMock = {
  ask: (a?: Partial<McpAsk>) => {
    asks = [...asks, { ...sampleAsk(), ...a }];
  },
};

export const mcpHandlers: Handlers = {
  mcp_tools: () => tools,
  mcp_settings_get: () => settings,
  mcp_settings_set: ({ settings: s }) => {
    const next = s as McpSettings;
    settings = { ...next, levels: { ...defaults(), ...next.levels } };
    return settings;
  },
  mcp_status: (): McpStatus => ({
    running: settings.enabled,
    error: null,
    socketPath: "/Users/alex/Library/Application Support/dev.snail.mail/mcp.sock",
    clients: settings.enabled
      ? [{ id: 1, name: "Claude Code", version: "2.1.0", connectedAt: now() - 3600, lastCallAt: now() - 120 }]
      : [],
    command: "/Applications/Snail.app/Contents/MacOS/snail",
    args: ["mcp"],
  }),
  mcp_activity: () => activity,
  mcp_activity_clear: () => {
    activity = [];
  },
  mcp_asks: () => asks,
  mcp_answer: ({ id, decision }) => {
    const ask = asks.find((a) => a.id === id);
    asks = asks.filter((a) => a.id !== id);
    if (!ask) return false;
    if ((decision as McpDecision) === "always")
      settings = { ...settings, levels: { ...settings.levels, [ask.tool]: "allow" } };
    activity = [
      {
        id: Date.now(),
        at: now(),
        client: ask.client,
        tool: ask.toolName,
        summary: ask.fields.map((f) => f.value).join(" · "),
        result: decision === "deny" ? "denied" : "askedAllowed",
      },
      ...activity,
    ];
    return true;
  },
};
