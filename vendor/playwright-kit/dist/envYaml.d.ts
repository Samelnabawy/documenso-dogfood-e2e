/**
 * Reads robotesta.env.yml with `yaml` (2.9.0, ISC; owner decision on PR #1349), strictly: one
 * document, no `---`/`%` markers, unique keys, no merge keys, no anchors or aliases, no tags, no
 * block scalars, no `__proto__`-like keys. Errors carry a line number and a closed code, never
 * the line's text (the library's own pretty messages quote the source, so they are not passed on).
 */
export type YamlValue = string | number | boolean | null | YamlValue[] | {
    [key: string]: YamlValue;
};
/** Parses the file; throws KitError(ENV_FILE_INVALID) with a line number on anything outside the rules. */
export declare function parseEnvYaml(source: string): YamlValue;
