// In-memory stand-in for the Rust backend, used when the UI runs in a plain browser
// (vite dev without Tauri, Playwright smoke tests). Answers commands by name.
//
// Each area keeps its handlers and fixture data in its own module:
//   ./platform.ts  diagnostics
//   ./accounts.ts  accounts, settings, sync
//   ./mail.ts      folders, threads, messages, compose
//   ./calendar.ts  calendars, events
//   ./pages.ts     pinned pages (no-ops)
//   ./mcp.ts       MCP server settings, status and approval prompts

import { accountHandlers, mockAccounts } from "./accounts";
import { calendarHandlers } from "./calendar";
import { mailHandlers } from "./mail";
import { mcpHandlers, mcpMock } from "./mcp";
import { pageHandlers } from "./pages";
import { platformHandlers } from "./platform";
import type { Handlers } from "./types";

const handlers: Handlers = {
  ...platformHandlers,
  ...accountHandlers,
  ...mailHandlers,
  ...calendarHandlers,
  ...pageHandlers,
  ...mcpHandlers,
};

// Lets e2e tests and screenshot scripts adjust the mock world from the page
// (e.g. put an account into the "needs sign-in" state). The mock never loads inside Tauri.
(globalThis as Record<string, unknown>).__snailMock = { accounts: mockAccounts, mcp: mcpMock };

export async function handle(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const h = handlers[cmd];
  if (!h) throw { kind: "other", message: `mock backend: no handler for ${cmd}` };
  // Simulate IPC latency so loading states are visible during development.
  await new Promise((r) => setTimeout(r, 40));
  return structuredClone(await h(args));
}
