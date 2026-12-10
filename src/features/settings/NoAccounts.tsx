import { CalendarDays, Mail } from "lucide-react";
import { useUi } from "@/lib/store";
import { Button, DragBar } from "@/components/ui";
import { useAccountsUi } from "./accountQueries";

/** Shown in Mail and Calendar until the first account is added. */
export function NoAccounts({ area }: { area: "mail" | "calendar" }) {
  const add = () => {
    useAccountsUi.getState().startAdd(area === "calendar" ? "google" : "choose");
    useUi.getState().openSettings("accounts");
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="no-accounts">
      <DragBar />
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 pb-24 text-center">
        <div className="mb-1 flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
          {area === "mail" ? <Mail className="size-7" /> : <CalendarDays className="size-7" />}
        </div>
        <h1 className="text-[17px] font-semibold">
          {area === "mail" ? "Your mail will appear here" : "Your calendars will appear here"}
        </h1>
        <p className="max-w-sm text-[13px] text-muted">
          {area === "mail"
            ? "Add a Google or IMAP account to start. Mail from all your accounts comes together in one inbox."
            : "Add a Google account to see its calendars. Events from every account show up side by side."}
        </p>
        <Button variant="primary" onClick={add} className="mt-1" data-testid="no-accounts-add">
          {area === "calendar" ? "Add a Google account" : "Add an account"}
        </Button>
      </div>
    </div>
  );
}
