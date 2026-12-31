/**
 * Names like the one that was asked for, for the answer to a missing file. From OpenCode 2.6.6 (MIT, licences/opencode.txt),
 * bd15a6c2, packages/core/src/tool/plugin/read.ts, changed so that two swapped letters count as one slip,
 * and with the types our stricter rules ask for.
 */
import { extname } from "node:path";

const canonical = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")

const stem = (name: string) => name.slice(0, name.length - extname(name).length) || name

export const editDistance = (a: string, b: string) => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  let older: number[] = []
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    // Two letters the wrong way round, as in mian, are one slip.
    for (let j = 2; j <= b.length; j++) if (i > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j]!, older[j - 2]! + 1)
    older = previous
    previous = current
  }
  return previous[b.length]!
}

// Ranks a folder's entries against a missing name: same name ignoring case, then same stem with
// another extension, then one containing the other, then a typo in the stem.
export const similar = (names: readonly string[], requested: string) => {
  const name = requested.toLowerCase()
  const wanted = stem(name)
  const typos = wanted.length < 3 ? 0 : wanted.length < 5 ? 1 : 2
  const tier = (candidate: string) => {
    if (candidate === name) return 1
    // Names that only differ in look-alike characters are what alternatePath recovers or deliberately skips.
    if (canonical(candidate) === canonical(name)) return undefined
    const found = stem(candidate)
    if (found === wanted) return 2
    if (
      Math.min(found.length, wanted.length) >= 3 &&
      (candidate.includes(name) || name.includes(candidate) || found.includes(wanted) || wanted.includes(found))
    )
      return 3
    // Folders can be huge, so skip the distance when the lengths alone rule out a typo.
    if (typos > 0 && Math.abs(found.length - wanted.length) <= typos && editDistance(found, wanted) <= typos) return 4
    return undefined
  }
  return names
    .filter((entry) => entry !== requested)
    .flatMap((entry) => {
      const rank = tier(entry.toLowerCase())
      return rank === undefined ? [] : [{ entry, rank, distance: editDistance(entry.toLowerCase(), name) }]
    })
    .sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.entry.localeCompare(b.entry))
    .slice(0, 3)
    .map((match) => match.entry)
}
