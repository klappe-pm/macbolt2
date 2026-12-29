"use client"

import * as React from "react"

import { GROUPS, PRIORITIES, SORTS, STATES, TIES, type BeadsGraph } from "./model"

/** How the screen's own words are written. An app whose labels are in sentence case asks for "sentence". */
export type LabelCase = "title" | "sentence"

/** Title Case to sentence case: every word after the first starts small, and a word in capitals stays as it is. */
export const sentence = (text: string) => text.replace(/(\s)([A-Z])(?![A-Z])/g, (_, space: string, letter: string) => space + letter.toLowerCase())

/** The words of the model that are not in its lists. */
const OTHER = ["Not Part Of Anything", "Not Written Down", "No Label", "Nobody Yet", "Not Set", "Document"]
const COUNT = /^\d+ (Items?|More)$/

export type Words = {
  /** A label this screen wrote. */
  say: (label: string) => string
  /** Text that may be the model's word or a person's: a group, a box, a state. Only the model's words change. */
  name: (text: string) => string
}

const AS_WRITTEN: Words = { say: (label) => label, name: (text) => text }
const WordsContext = React.createContext<Words>(AS_WRITTEN)

export const useWords = () => React.useContext(WordsContext)

/** The words for one graph. A title a person gave a bead, a label, a name or a path is never changed. */
export function wordsOf(graph: BeadsGraph, labelCase: LabelCase = "title"): Words {
  if (labelCase === "title") return AS_WRITTEN
  const own = new Set<string>([...Object.values(STATES), ...PRIORITIES, ...Object.values(GROUPS), ...Object.values(SORTS), ...TIES, ...OTHER, ...graph.levels.map((level) => level.name)])
  // A box of a drawing says "at-2, In Progress": the id is a person's, the state is the model's.
  const tail = (text: string) => {
    const at = text.lastIndexOf(", ")
    return at >= 0 && own.has(text.slice(at + 2)) ? text.slice(0, at + 2) + sentence(text.slice(at + 2)) : text
  }
  return { say: sentence, name: (text) => (own.has(text) || COUNT.test(text) ? sentence(text) : tail(text)) }
}

export function WordsProvider({ graph, labelCase, children }: { graph: BeadsGraph; labelCase?: LabelCase; children: React.ReactNode }) {
  const words = React.useMemo(() => wordsOf(graph, labelCase), [graph, labelCase])
  return <WordsContext.Provider value={words}>{children}</WordsContext.Provider>
}
