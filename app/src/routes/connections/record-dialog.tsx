import { useEffect, useState, type FormEvent } from "react";
import { Mono, useRunAction } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DnsRecord, RecordList } from "./types";

interface Form {
  type: string;
  name: string;
  value: string;
  ttl: string;
  priority: string;
}

const blank = (types: string[]): Form => ({ type: types[0] ?? "A", name: "@", value: "", ttl: "", priority: "10" });

const HINT: Record<string, string> = {
  A: "An IPv4 address, such as 76.76.21.21",
  AAAA: "An IPv6 address",
  CNAME: "A host name, such as cname.vercel-dns.com",
  ALIAS: "A host name the domain itself should follow",
  MX: "The mail server's host name",
  TXT: "Text, such as a verification code or an SPF rule",
  NS: "A name server's host name",
  CAA: 'Flags, tag and value, such as 0 issue "letsencrypt.org"',
};

/**
 * Adds a record, or changes the one passed in. Saving runs `dns.saveRecord`, which first shows the
 * exact request and waits for a yes before anything is sent to the provider.
 */
export function RecordDialog({
  domain,
  provider,
  record,
  onClose,
}: {
  domain: string;
  provider: NonNullable<RecordList["provider"]>;
  /** A record to change, "new" to add one, or null when closed. */
  record: DnsRecord | "new" | null;
  onClose: () => void;
}) {
  const run = useRunAction();
  const editing = record && record !== "new" ? record : null;
  const [form, setForm] = useState<Form>(blank(provider.types));
  const [busy, setBusy] = useState(false);
  // Fill the form when a different record is opened, not each time the list behind it is read again.
  const opened = record ? (record === "new" ? "new" : record.id) : null;
  useEffect(() => {
    if (!opened) return;
    setForm(
      editing
        ? { type: editing.type, name: editing.name, value: editing.value, ttl: editing.ttl != null ? String(editing.ttl) : "", priority: editing.priority != null ? String(editing.priority) : "10" }
        : blank(provider.types),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const set = (key: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  // `vercel dns add` takes no TTL: a new record there gets Vercel's own, so the field is off rather than ignored.
  const noTtl = !editing && provider.id === "vercel";
  const ttl = noTtl || form.ttl.trim() === "" ? null : Number(form.ttl);
  // An empty priority is not 0 (the most preferred): it is left to the core, which uses 10.
  const priority = form.type === "MX" && form.priority.trim() !== "" ? Number(form.priority) : null;
  const valid = form.value.trim() !== "" && form.name.trim() !== "" && (ttl === null || Number.isInteger(ttl)) && (priority === null || Number.isInteger(priority));
  // GoDaddy names a record by its type and name, so those cannot change on an existing one.
  const fixedName = !!editing && provider.id === "godaddy";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    const result = await run({
      label: editing ? "Save record" : "Add record",
      kind: "change",
      cmd: "dns.saveRecord",
      args: { domain, id: editing?.id, type: form.type, name: form.name.trim(), value: form.value.trim(), ttl, priority },
      refresh: ["dns"],
    });
    setBusy(false);
    if (result && result.ok !== false && (result.done || result.dryRun)) onClose();
  };

  return (
    <Dialog open={!!record} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Change ${editing.type} record ${editing.name}` : `Add a record to ${domain}`}</DialogTitle>
          <DialogDescription>
            Saved at {provider.name}. You see the exact request and confirm it before it is sent.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-[7rem_1fr] gap-3">
            <div className="space-y-1">
              <Label htmlFor="record-type">Type</Label>
              <select
                id="record-type"
                className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm disabled:opacity-60"
                value={form.type}
                disabled={fixedName}
                onChange={set("type")}
              >
                {(provider.types.includes(form.type) ? provider.types : [form.type, ...provider.types]).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="record-name">Name</Label>
              <Input id="record-name" value={form.name} onChange={set("name")} disabled={fixedName} spellCheck={false} autoComplete="off" />
            </div>
          </div>
          <p className="text-xs text-mute">
            Use <Mono>@</Mono> for {domain} itself, or a name such as <Mono>www</Mono> for www.{domain}.
          </p>
          <div className="space-y-1">
            <Label htmlFor="record-value">Value</Label>
            <Input id="record-value" value={form.value} onChange={set("value")} spellCheck={false} autoComplete="off" autoFocus />
            <p className="text-xs text-mute">{HINT[form.type] ?? ""}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="record-ttl">TTL in seconds</Label>
              <Input id="record-ttl" inputMode="numeric" placeholder={`${provider.name}'s default`} value={noTtl ? "" : form.ttl} onChange={set("ttl")} disabled={noTtl} />
              {noTtl ? <p className="text-xs text-mute">Vercel sets the TTL of a new record. Change it once the record is added.</p> : null}
            </div>
            {form.type === "MX" ? (
              <div className="space-y-1">
                <Label htmlFor="record-priority">Priority</Label>
                <Input id="record-priority" inputMode="numeric" placeholder="10" value={form.priority} onChange={set("priority")} />
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {editing ? "Save record" : "Add record"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
