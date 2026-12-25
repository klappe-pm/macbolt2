import { Tag, fmt, type Tone } from "@/components/bolt";
import type { UpdateKind } from "./types";

export const LIST = "/updates";
export const crumbs = [{ to: LIST, label: "Component updates" }];

/** A run log's screen. The id is the log's file name. */
export const runTo = (id: string) => `/updates/runs/${fmt.enc(id)}`;

/** The pull request screen takes `owner/repo#n`. */
export const pullTo = (id: string) => `/pulls/${fmt.enc(id)}`;

const KIND_TONE: Record<string, Tone> = { patch: "go", minor: "act", major: "stop", ahead: "none", unknown: "warn", current: "none" };
const KIND_WORD: Record<string, string> = { patch: "Patch", minor: "Minor", major: "Major", ahead: "Ahead", unknown: "Unknown", current: "Current" };

/** The release kind as a word on a tinted tag: the word carries the meaning. */
export function KindTag({ kind, breaking }: { kind: UpdateKind | string | null; breaking?: boolean }) {
  const k = kind ?? "unknown";
  return (
    <Tag tone={KIND_TONE[k] ?? "none"}>
      {KIND_WORD[k] ?? k}
      {breaking && k !== "major" ? ", breaking" : ""}
    </Tag>
  );
}

export const tone = (t: string | null | undefined): Tone | undefined => (t === "go" || t === "warn" || t === "stop" ? t : undefined);
