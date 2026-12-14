import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUi } from "@/lib/store";
import { Button, Field, TextInput } from "@/components/ui";
import { hostOf, normalizeUrl, usePages } from "./store";

/** "Add page": a web address and the name it gets in the sidebar. */
export function AddPageDialog() {
  const adding = usePages((s) => s.adding);
  return adding ? <AddPageForm onClose={() => usePages.getState().setAdding(false)} /> : null;
}

function AddPageForm({ onClose }: { onClose: () => void }) {
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    addressRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(address);
    if (!url) {
      setError("Enter a web address, like https://claude.ai/artifact/…");
      return;
    }
    usePages.getState().add(name || hostOf(url), url);
    useUi.getState().setMode("pages");
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/25"
      data-floating-layer
      data-modal-layer
      data-hotkeys-blocked
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-label="Add page"
        onSubmit={submit}
        className="w-[420px] rounded-xl border border-line bg-elevated p-5 shadow-pop"
      >
        <h2 className="mb-1 text-[15px] font-medium">Add page</h2>
        <p className="mb-4 text-[12.5px] text-muted">
          Any https page works. It opens inside Snail with its own sign-in, which Snail keeps between launches.
        </p>
        <div className="space-y-3">
          <Field label="Address">
            <TextInput
              ref={addressRef}
              value={address}
              placeholder="https://claude.ai/artifact/…"
              onChange={(e) => {
                setAddress(e.target.value);
                setError(null);
              }}
              aria-invalid={!!error}
            />
          </Field>
          <Field label="Name in the sidebar">
            <TextInput
              value={name}
              placeholder={normalizeUrl(address) ? hostOf(normalizeUrl(address)!) : "Job Applications"}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {error && (
            <p role="alert" className="text-[12.5px] text-danger">
              {error}
            </p>
          )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Add page
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
