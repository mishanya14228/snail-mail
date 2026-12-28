import { useQueryClient } from "@tanstack/react-query";
import { Volume2 } from "lucide-react";
import { api } from "@/lib/ipc";
import { useSaveSettings, useSettings } from "@/lib/queries";
import type { AppSettings } from "@/lib/types";
import { IconButton, Spinner, Toggle } from "@/components/ui";
import {
  ErrorNote,
  Segmented,
  Select,
  SettingsGroup,
  SettingsRow,
} from "./controls";

const POLL_PRESETS = [1, 2, 5, 10, 15, 30, 60, 120];

const CALENDAR_VIEWS = [
  { value: "day", label: "Day" },
  { value: "4day", label: "4 days" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "schedule", label: "Schedule" },
];

/** macOS system sounds (/System/Library/Sounds). */
const SYSTEM_SOUNDS = [
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
];

/** A notification sound picker; the speaker button sends a test notification with that sound. */
function SoundPicker({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Select
        id={id}
        label={label}
        value={value}
        onChange={onChange}
        className="w-[168px]"
      >
        <option value="default">macOS default</option>
        {SYSTEM_SOUNDS.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
        <option value="none">None</option>
      </Select>
      <IconButton
        label={`Play ${label.toLowerCase()}`}
        size="sm"
        disabled={value === "none"}
        onClick={() =>
          void api.platform.testNotification(value).catch(() => {})
        }
      >
        <Volume2 className="size-4" />
      </IconButton>
    </div>
  );
}

function minutesLabel(m: number) {
  if (m === 60) return "Every hour";
  if (m > 60 && m % 60 === 0) return `Every ${m / 60} hours`;
  return m === 1 ? "Every minute" : `Every ${m} minutes`;
}

export function GeneralSettings() {
  const qc = useQueryClient();
  const { data: settings, isLoading, error } = useSettings();
  const save = useSaveSettings();

  if (isLoading) {
    return (
      <div className="flex justify-center py-16 text-muted">
        <Spinner />
      </div>
    );
  }
  if (!settings)
    return (
      <ErrorNote>
        Could not load settings{error ? `: ${String(error)}` : ""}.
      </ErrorNote>
    );

  // Merge into the latest cached value, which may already hold a change still being saved.
  const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) =>
    save.mutate({
      ...(qc.getQueryData<AppSettings>(["settings"]) ?? settings),
      [key]: value,
    });
  const pollOptions = POLL_PRESETS.includes(settings.pollMinutes)
    ? POLL_PRESETS
    : [...POLL_PRESETS, settings.pollMinutes].sort((a, b) => a - b);

  return (
    <div className="space-y-8" data-testid="general-settings">
      <SettingsGroup title="Sync">
        <SettingsRow
          label="Check for new mail and events"
          htmlFor="poll-minutes"
          description="New inbox mail usually arrives instantly by push; this covers other folders and calendars. Snail also refreshes whenever you switch to it."
        >
          <Select
            id="poll-minutes"
            value={settings.pollMinutes}
            onChange={(v) => set("pollMinutes", Number(v))}
            className="w-[168px]"
          >
            {pollOptions.map((m) => (
              <option key={m} value={m}>
                {minutesLabel(m)}
              </option>
            ))}
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="Notifications"
        description="Per-account mail notifications are under Accounts."
      >
        <SettingsRow
          label="New mail"
          description="A banner for each new message in your inboxes."
        >
          <Toggle
            label="New mail notifications"
            checked={settings.notifyMail}
            onChange={(v) => set("notifyMail", v)}
          />
        </SettingsRow>
        {settings.notifyMail && (
          <SettingsRow label="Mail sound" htmlFor="mail-sound">
            <SoundPicker
              id="mail-sound"
              label="Mail sound"
              value={settings.mailSound}
              onChange={(v) => set("mailSound", v)}
            />
          </SettingsRow>
        )}
        <SettingsRow
          label="Event reminders"
          description="Uses each event's reminders from Google Calendar."
        >
          <Toggle
            label="Event reminders"
            checked={settings.notifyEvents}
            onChange={(v) => set("notifyEvents", v)}
          />
        </SettingsRow>
        {settings.notifyEvents && (
          <SettingsRow label="Reminder sound" htmlFor="event-sound">
            <SoundPicker
              id="event-sound"
              label="Reminder sound"
              value={settings.eventSound}
              onChange={(v) => set("eventSound", v)}
            />
          </SettingsRow>
        )}
      </SettingsGroup>

      <SettingsGroup title="Mail">
        <SettingsRow
          label="Load remote images"
          description="Remote images can tell senders when and where you opened a message. When blocked, each message offers “Load images”."
        >
          <Segmented
            label="Load remote images"
            value={settings.remoteImages}
            onChange={(v) => set("remoteImages", v)}
            options={[
              { value: "never", label: "Ask" },
              { value: "always", label: "Always" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label="Sender logos"
          description="Shows the logo a company’s own website publishes in place of initials. Snail downloads them in the background during sync, from the sender’s domain only."
        >
          <Toggle label="Sender logos" checked={settings.senderLogos} onChange={(v) => set("senderLogos", v)} />
        </SettingsRow>
        <SettingsRow
          label="Undo send"
          description="A sent message waits this long before it leaves, so you can take it back. Replies and forwards too."
        >
          <Segmented
            label="Undo send"
            value={String(settings.undoSendSeconds ?? 10)}
            onChange={(v) => set("undoSendSeconds", Number(v))}
            options={[
              { value: "0", label: "Off" },
              { value: "5", label: "5 s" },
              { value: "10", label: "10 s" },
              { value: "20", label: "20 s" },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Calendar">
        <SettingsRow label="Week starts on">
          <Segmented
            label="Week starts on"
            value={settings.weekStart}
            onChange={(v) => set("weekStart", v)}
            options={[
              { value: 0, label: "Sunday" },
              { value: 1, label: "Monday" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label="Default view"
          htmlFor="default-view"
          description="The view Calendar opens in."
        >
          <Select
            id="default-view"
            value={settings.calendarView}
            onChange={(v) => set("calendarView", v)}
            className="w-[168px]"
          >
            {CALENDAR_VIEWS.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </Select>
        </SettingsRow>
        <SettingsRow label="Show declined events">
          <Toggle
            label="Show declined events"
            checked={settings.showDeclined}
            onChange={(v) => set("showDeclined", v)}
          />
        </SettingsRow>
        <SettingsRow label="Dim past events">
          <Toggle
            label="Dim past events"
            checked={settings.dimPastEvents}
            onChange={(v) => set("dimPastEvents", v)}
          />
        </SettingsRow>
        <SettingsRow
          label="Countdown in the menu bar"
          description="Shows the next meeting next to Snail's menu bar icon during its last hour, like “Standup · 12 min”."
        >
          <Toggle
            label="Countdown in the menu bar"
            checked={settings.menuBarCountdown ?? true}
            onChange={(v) => set("menuBarCountdown", v)}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
