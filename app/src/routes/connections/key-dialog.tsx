import { useEffect, useState, type FormEvent } from "react";
import { ActionButton, Mono, useRunAction } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Provider } from "./types";

/**
 * Asks for a provider's API key and stores it in the macOS Keychain with `dns.setKey`.
 * The key goes straight to the core as an action argument: it is never put in a query, a URL or the page's cache.
 */
export function KeyDialog({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  const run = useRunAction();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setValues({}), [provider?.id]);
  const fields = provider?.fields ?? [];
  const complete = fields.every((f) => (values[f.key] ?? "").trim().length > 0);

  const close = () => {
    setValues({});
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!provider || !complete || busy) return;
    setBusy(true);
    const result = await run({
      label: "Store key",
      kind: "change",
      cmd: "dns.setKey",
      args: { provider: provider.id, fields: Object.fromEntries(fields.map((f) => [f.key, (values[f.key] ?? "").trim()])) },
      refresh: ["dns", "accounts"],
    });
    setBusy(false);
    if (result && result.ok !== false && (result.done || result.dryRun)) close();
  };

  return (
    <Dialog open={!!provider} onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{provider?.ready ? `Replace the ${provider.name} API key` : `Add a ${provider?.name ?? ""} API key`}</DialogTitle>
          <DialogDescription>
            Stored in the macOS Keychain under <Mono>dev.macbolt.operator</Mono>. MacBolt uses it to read your domains and, after you
            confirm each change, to edit DNS records. It is never shown again or written to a file.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {fields.map((f, i) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`key-${f.key}`}>{f.label}</Label>
              <Input
                id={`key-${f.key}`}
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                autoFocus={i === 0}
                spellCheck={false}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </div>
          ))}
          {provider ? (
            <p className="text-xs text-mute">
              Create a key at <Mono>{provider.docs.replace("https://", "")}</Mono>.
              {provider.canEdit ? "" : ` ${provider.whyNot ?? ""}`}
            </p>
          ) : null}
          <DialogFooter className="items-center sm:justify-between">
            <span>
              {provider?.ready ? (
                <ActionButton
                  action={{ label: "Remove stored key", kind: "change", cmd: "dns.removeKey", args: { provider: provider.id }, tone: "stop", refresh: ["dns", "accounts"] }}
                />
              ) : null}
            </span>
            <span className="flex gap-2">
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!complete || busy}>
                Store key
              </Button>
            </span>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
