import { describe, expect, it } from "vitest";
import type { Folder, FolderRole } from "@/lib/types";
import { moveTargets } from "./ThreadMenu";

const f = (id: number, accountId: string, path: string, role: FolderRole | null, depth = 0): Folder => ({
  id,
  accountId,
  path,
  name: path.split("/").pop()!,
  depth,
  role,
  unread: 0,
  total: 0,
  selectable: true,
});

const folders = [
  f(1, "a", "INBOX", "inbox"),
  f(2, "a", "Archive", "archive"),
  f(3, "a", "Junk", "junk"),
  f(4, "a", "Trash", "trash"),
  f(5, "a", "Sent", "sent"),
  f(6, "a", "Travel", null),
  f(7, "a", "Interviews", null),
  f(11, "b", "INBOX", "inbox"),
  f(12, "b", "Junk", "junk"),
  f(13, "b", "Clients", null),
];

describe("moveTargets", () => {
  it("lists roles first, then the account's own folders, leaving out where it already is", () => {
    const got = moveTargets(folders, ["a"], { kind: "unified", role: "inbox" });
    expect(got.map((t) => t.label)).toEqual(["Archive", "Spam", "Interviews", "Travel"]);
    expect(got[0].action).toEqual({ kind: "done" });
    expect(got[2].action).toEqual({ kind: "move", folderId: 7 });
  });

  it("offers Inbox from a folder view, but not that folder", () => {
    const got = moveTargets(folders, ["a"], { kind: "folder", folderId: 6 });
    expect(got.map((t) => t.label)).toEqual(["Inbox", "Archive", "Spam", "Interviews"]);
  });

  it("only offers roles every account has when accounts mix", () => {
    const got = moveTargets(folders, ["a", "b"], { kind: "pins" });
    expect(got.map((t) => t.label)).toEqual(["Inbox", "Spam"]);
  });
});
