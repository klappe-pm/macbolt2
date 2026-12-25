import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Mono, fmt, useRunAction } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Scope } from "./types";

const KINDS: Record<string, { noun: string; what: string; hint: string }> = {
  skills: { noun: "skill", what: "What it does and when to use it", hint: "Agents read this to decide when to use the skill." },
  rules: { noun: "rule", what: "The rule", hint: "Every session it is on for must follow this." },
  agents: { noun: "agent definition", what: "What it does and when to use it", hint: "It starts with read-only tools. Add more in its file." },
  hooks: { noun: "hook", what: "What it does", hint: "It starts as a script that does nothing, for every project. Write its steps next." },
};

const EVENTS = [
  { id: "SessionStart", label: "When a session starts" },
  { id: "SessionEnd", label: "When a session ends" },
  { id: "PreToolUse", label: "Before a tool runs" },
  { id: "PostToolUse", label: "After a tool runs" },
];

/** What a typed name becomes in the source: lowercase words joined by dashes. */
// Accents are dropped first ("café" becomes "cafe", not "caf"), and the name is cut to 64 before the dashes
// at its ends are removed, so a cut never leaves a trailing dash the core refuses.
export const kebab = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");

/** The "New skill" button and its form. Saves to the source, then opens the new item so its text can be written. */
export function CreateItem({ kind, scopes }: { kind: string; scopes: Scope[] }) {
  const run = useRunAction();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState("global");
  const [event, setEvent] = useState("SessionStart");
  const [matcher, setMatcher] = useState("");
  const k = KINDS[kind];
  if (!k) return null;
  const id = kebab(name);
  const ready = !!id && !!description.trim() && !busy;
  // Why Create is off, said beside it rather than left to guess.
  const why = busy ? null : !name.trim() ? "Type a name." : !id ? "The name needs at least one letter or digit from a to z or 0 to 9." : !description.trim() ? `Say ${k.what.toLowerCase()}.` : null;
  const forTool = kind === "hooks" && event.endsWith("ToolUse");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const result = await run({
      label: `Create ${k.noun}`,
      kind: "change",
      cmd: "config.create",
      args: { kind, name: id, description: description.trim(), scope, ...(kind === "hooks" ? { event } : {}), ...(forTool && matcher.trim() ? { matcher: matcher.trim() } : {}) },
      refresh: ["config", "drift"],
    });
    setBusy(false);
    if (!result || result.ok === false || !(result.done || result.dryRun)) return;
    setOpen(false);
    setName("");
    setDescription("");
    const made = (result as { id?: string }).id;
    if (made) navigate(`/config/item/${kind}/${fmt.enc(made)}`);
  };

  return (
    <>
      <Button size="xs" onClick={() => setOpen(true)}>
        New {k.noun}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New {k.noun}</DialogTitle>
            <DialogDescription>Saved to your source. It reaches a session after the next sync.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="new-name">Name</Label>
              <Input id="new-name" autoFocus autoComplete="off" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
              {id && id !== name ? (
                <p className="text-xs text-mute">
                  Saved as <Mono>{id}</Mono>
                </p>
              ) : name.trim() && !id ? (
                <p className="text-xs text-warn">{why}</p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor="new-what">{k.what}</Label>
              <Textarea id="new-what" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
              <p className="text-xs text-mute">{k.hint}</p>
            </div>
            {kind === "hooks" ? (
              <div className="space-y-1">
                <Label htmlFor="new-event">Runs</Label>
                <Select value={event} onValueChange={setEvent}>
                  <SelectTrigger id="new-event" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EVENTS.map((x) => (
                      <SelectItem key={x.id} value={x.id}>
                        {x.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-mute">These four events are the ones this form can register. For another (Stop, Notification, SubagentStart and the like) add the hook here, then move its entry in hooks/hooks.json by hand.</p>
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor="new-scope">On for</Label>
                <Select value={scope} onValueChange={setScope}>
                  <SelectTrigger id="new-scope" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {scopes.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.id === "global" ? "Every project" : s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {forTool ? (
              <div className="space-y-1">
                <Label htmlFor="new-matcher">Which tools</Label>
                <Input id="new-matcher" autoComplete="off" spellCheck={false} placeholder="All tools, or names such as Bash|Edit" value={matcher} onChange={(e) => setMatcher(e.target.value)} />
              </div>
            ) : null}
            <DialogFooter>
              {why && id ? <span className="mr-auto self-center text-xs text-mute">{why}</span> : null}
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!ready} title={why ?? undefined}>
                Create {k.noun}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
