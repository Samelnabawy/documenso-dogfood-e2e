import { isAlias, isMap, isPair, isScalar, isSeq, parseAllDocuments, visit, type Document } from "yaml";
import { KitError } from "./errors.js";

/**
 * Reads robotesta.env.yml with `yaml` (2.9.0, ISC; owner decision on PR #1349), strictly: one
 * document, no `---`/`%` markers, unique keys, no merge keys, no anchors or aliases, no tags, no
 * block scalars, no `__proto__`-like keys. Errors carry a line number and a closed code, never
 * the line's text (the library's own pretty messages quote the source, so they are not passed on).
 */
export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype", "<<"]);

function fail(line: number | null, reason: string): never {
  throw new KitError("ENV_FILE_INVALID", line === null ? reason : `line ${line}: ${reason}`);
}

function lineOf(doc: Document, offset: number | undefined): number | null {
  if (offset === undefined) return null;
  const src = (doc as unknown as { _src?: string })._src;
  if (typeof src !== "string") return null;
  return src.slice(0, offset).split("\n").length;
}

/** Parses the file; throws KitError(ENV_FILE_INVALID) with a line number on anything outside the rules. */
export function parseEnvYaml(source: string): YamlValue {
  const text = source.replace(/^﻿/, "");
  if (text.trim() === "") fail(null, "empty file");
  const docs = parseAllDocuments(text, { uniqueKeys: true, merge: false, prettyErrors: false, strict: true, version: "1.2" });
  const list = Array.isArray(docs) ? docs : [docs];
  if (list.length !== 1) fail(null, "documents and directives are not supported");
  const doc = list[0] as Document;
  (doc as unknown as { _src: string })._src = text;
  for (const e of [...doc.errors, ...doc.warnings]) {
    const at = e.pos?.[0];
    const line = e.linePos?.[0]?.line ?? (at === undefined ? null : text.slice(0, at).split("\n").length);
    if (e.code === "DUPLICATE_KEY") fail(line, "duplicate key");
    if (e.code === "TAB_AS_INDENT") fail(line, "tab in indentation");
    fail(line, `invalid YAML (${e.code})`);
  }
  if (doc.directives?.docStart || doc.directives?.yaml.explicit) fail(1, "documents and directives are not supported");
  visit(doc, {
    Alias(_k, node) {
      fail(lineOf(doc, node.range?.[0]), "unsupported YAML feature (alias)");
    },
    Node(_k, node) {
      if (isAlias(node)) return;
      const n = node as { anchor?: string; tag?: string; range?: [number, number, number] };
      if (n.anchor) fail(lineOf(doc, n.range?.[0]), "unsupported YAML feature (anchor)");
      if (n.tag) fail(lineOf(doc, n.range?.[0]), "unsupported YAML feature (tag)");
      if (isScalar(node) && (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED")) fail(lineOf(doc, n.range?.[0]), "unsupported YAML feature (block scalar)");
    },
    Pair(_k, pair) {
      if (!isPair(pair)) return;
      const key = isScalar(pair.key) ? pair.key.value : null;
      // A number, boolean or null key would be turned into text and could collide with a quoted one.
      if (typeof key !== "string") fail(lineOf(doc, (pair.key as { range?: [number] } | null)?.range?.[0]), "mapping keys must be text");
      if (typeof key === "string" && RESERVED_KEYS.has(key)) fail(lineOf(doc, (pair.key as { range?: [number] }).range?.[0]), key === "<<" ? "merge keys are not supported" : "reserved mapping key");
    },
  });
  const root = doc.contents;
  if (!isMap(root) && !isSeq(root) && !isScalar(root)) fail(null, "empty file");
  return doc.toJS({ maxAliasCount: 0 }) as YamlValue;
}
