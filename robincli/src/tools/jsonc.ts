/**
 * JSON as people write it by hand, with comments and a comma at the end of a list. A change touches only the rule it is
 * about: what else stands in the file keeps its place, its comments and its line endings.
 */
import { findNodeAtLocation, type JSONPath, type Node, type ParseError, parse, parseTree } from "jsonc-parser";

const LOOSE = { allowTrailingComma: true };

/** Undefined when it can't be read. Most files are plain JSON, and for those the parser isn't needed. */
export function readLoose(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    const errors: ParseError[] = [];
    const value: unknown = parse(text, errors, LOOSE);
    return errors.length ? undefined : { value };
  }
}

let parsedCache: { text: string; root: Node | undefined; breaks: number[] } | undefined;

function treeOf(text: string): { root: Node | undefined; breaks: number[] } {
  if (parsedCache?.text === text) return parsedCache;
  const breaks: number[] = [];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) breaks.push(i);
  parsedCache = { text, root: parseTree(text, [], LOOSE), breaks };
  return parsedCache;
}

function lineAt(breaks: readonly number[], offset: number): number {
  let lo = 0;
  let hi = breaks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (breaks[mid]! < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

const nodeAt = (text: string, path: JSONPath): Node | undefined => {
  const { root } = treeOf(text);
  return root && findNodeAtLocation(root, path);
};

/** The line a value stands on, counted from 1. */
export function lineOf(text: string, path: JSONPath): number | undefined {
  const { root, breaks } = treeOf(text);
  const node = root && findNodeAtLocation(root, path);
  return node && lineAt(breaks, node.offset);
}

/** The lines of names that stand a second time in the same object, where only the last one counts. */
export function twiceIn(text: string): number[] {
  const { root, breaks } = treeOf(text);
  const lines: number[] = [];
  const walk = (node: Node | undefined) => {
    if (node?.type === "object" && node.children) {
      const seen = new Set<unknown>();
      for (const prop of node.children) {
        const key = prop.children?.[0];
        if (!key) continue;
        if (seen.has(key.value)) lines.push(lineAt(breaks, key.offset));
        else seen.add(key.value);
      }
    }
    node?.children?.forEach(walk);
  };
  walk(root);
  return lines;
}

const endOf = (node: Node) => node.offset + node.length;
/** How far a line is moved in, by a place in it. */
const indentAt = (text: string, at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0];
const stepOf = (text: string) => /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
const isOneLine = (text: string, node: Node) => !text.slice(node.offset, endOf(node)).includes("\n");
/** Where the comma behind a value ends, with comments between the two, or undefined when there is none. */
function commaAfter(text: string, end: number): number | undefined {
  const comma = /(?:\s|\/\*[\s\S]*?\*\/|\/\/.*)*,/y;
  comma.lastIndex = end;
  return comma.test(text) ? comma.lastIndex : undefined;
}
/** Where the comment ends that stands behind something on the same line. */
function remarkAfter(text: string, at: number): number {
  const remark = /[ \t]*(?:\/\*.*?\*\/[ \t]*)*(?:\/\/[^\r\n]*)?/y;
  remark.lastIndex = at;
  return remark.test(text) ? remark.lastIndex : at;
}

function written(text: string, value: unknown, indent: string, onOneLine: boolean): string {
  const whole = JSON.stringify(value, null, onOneLine ? 1 : stepOf(text));
  return onOneLine ? whole.replace(/\n */g, " ") : whole.replaceAll("\n", `${newline(text)}${indent}`);
}
const newline = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/** Puts a value last into an object (under `key`) or a list. */
function append(text: string, into: Node, value: unknown, key?: string): string {
  const piece = (indent: string, onOneLine: boolean) => (key === undefined ? "" : `${JSON.stringify(key)}: `) + written(text, value, indent, onOneLine);
  const last = into.children?.at(-1);
  const br = newline(text);
  if (!last) {
    const close = endOf(into) - 1;
    const outer = indentAt(text, into.offset);
    const inner = outer + stepOf(text);
    return `${text.slice(0, close).trimEnd()}${br}${inner}${piece(inner, false)}${br}${outer}${text.slice(close)}`;
  }
  const end = endOf(last);
  const comma = commaAfter(text, end);
  const before = comma === undefined ? `${text.slice(0, end)},` : text.slice(0, comma);
  if (isOneLine(text, into)) return `${before} ${piece("", true)}${text.slice(comma ?? end)}`;
  const from = comma ?? end;
  const at = remarkAfter(text, from);
  const indent = indentAt(text, last.offset);
  return `${before}${text.slice(from, at).trimEnd()}${br}${indent}${piece(indent, false)}${comma === undefined ? "" : ","}${text.slice(at)}`;
}

/** Sets a value, and makes the objects on the way to it. What is new stands last where it belongs. Undefined when the way leads through something else. */
export function setIn(text: string, path: JSONPath, value: unknown): string | undefined {
  const there = nodeAt(text, path);
  if (there) return text.slice(0, there.offset) + written(text, value, indentAt(text, there.offset), isOneLine(text, there)) + text.slice(endOf(there));
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const into = nodeAt(text, path.slice(0, depth));
    if (!into) continue;
    const isList = typeof path[depth] === "number";
    if (into.type !== (isList ? "array" : "object")) return undefined;
    const made = path.slice(depth + 1).reduceRight<unknown>((inner, key) => (typeof key === "number" ? [inner] : { [key]: inner }), value);
    return append(text, into, made, isList ? undefined : String(path[depth]));
  }
  return undefined;
}

/** Takes a value out, with the comment behind it on its line, and the objects that are empty after it. */
export function removeIn(text: string, path: JSONPath): string {
  const value = nodeAt(text, path);
  if (!value || !path.length) return text;
  const node = value.parent?.type === "property" ? value.parent : value;
  const siblings = node.parent!.children!;
  const before = siblings[siblings.indexOf(node) - 1];
  const isLast = siblings.at(-1) === node;
  const comma = commaAfter(text, endOf(node));
  const lineStart = text.lastIndexOf("\n", node.offset - 1) + 1;
  const end = remarkAfter(text, comma ?? endOf(node));
  const hasOwnLines = !text.slice(lineStart, node.offset).trim() && /^(\r?\n|$)/.test(text.slice(end));
  let out: string;
  if (hasOwnLines) {
    const rest = text.slice(end).replace(/^\r?\n/, "");
    const head = text.slice(0, lineStart);
    const spare = isLast && comma === undefined && before ? commaAfter(text, endOf(before)) : undefined;
    out = (spare === undefined ? head : head.slice(0, spare - 1) + head.slice(spare)) + rest;
  } else if (isLast && before) out = text.slice(0, endOf(before)) + text.slice(endOf(node));
  else out = text.slice(0, node.offset) + text.slice(comma ?? endOf(node)).replace(/^[ \t]+/, comma === undefined ? " " : "");
  const above = path.slice(0, -1);
  const left = nodeAt(out, above);
  const isBare = left && !left.children?.length && !out.slice(left.offset + 1, endOf(left) - 1).trim();
  return isBare && above.length ? removeIn(out, above) : out;
}
