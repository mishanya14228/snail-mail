import type { PlatformInfo } from "../types";
import type { Handlers } from "./types";

export const platformHandlers: Handlers = {
  platform_info: (): PlatformInfo => ({
    version: "0.1.0",
    dev: true,
    dataDir: "(browser preview — mock data)",
    secretStore: "file",
    os: "browser",
  }),
  platform_test_notification: () => 1,
  platform_test_keychain: () => ({
    ok: false,
    foundPrevious: false,
    previousWrittenAt: null,
    error: "Not available in the browser preview",
  }),
  platform_set_badge: () => undefined,
};
