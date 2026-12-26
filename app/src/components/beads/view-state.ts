import type { Filters, GroupBy, LinkType } from "./model"

export type Look = "tree" | "connections" | "list"
/** Everything a person can set on the screen, as plain data, so an app can keep it or put it in an address. */
export type BeadsView = Required<Pick<Filters, "search" | "sort" | "reverse" | "done">> & {
  look: Look
  /** One level, or "" for all. */
  level: string
  state: string
  /** Up to three, the outermost first. */
  groups: GroupBy[]
  /** The group that is open, as the keys that lead to it. */
  inside: string[]
  links: LinkType[]
}

export const FIRST_VIEW: BeadsView = {
  look: "tree", search: "", level: "", state: "", done: false, sort: "level", reverse: false, groups: ["level", "part", "state"], inside: [], links: ["waits-for"],
}
