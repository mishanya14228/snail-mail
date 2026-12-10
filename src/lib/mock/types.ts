export type Handler = (args: Record<string, unknown>) => unknown;
export type Handlers = Record<string, Handler>;

/** Fixed "now" for the mock world is the real current time; fixtures are built relative to it. */
export const MOCK_NOW = new Date();
