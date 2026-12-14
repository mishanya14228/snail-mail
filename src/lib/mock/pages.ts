import type { Handlers } from "./types";

/** The browser preview has no native webviews: pages show a placeholder instead. */
export const pageHandlers: Handlers = {
  page_show: () => undefined,
  page_hide_all: () => undefined,
  page_reload: () => undefined,
  page_back: () => undefined,
  page_open_in_browser: () => undefined,
  page_close: () => undefined,
};
