/** Why a derived expectation was refused. */
export type DerivedExpectationError = "DERIVED_EMPTY" | "DERIVED_TOO_LONG" | "DERIVED_NO_TARGET" | "DERIVED_BAD_TOKEN" | "DERIVED_BAD_SYNTAX" | "DERIVED_BAD_ROUND" | "DERIVED_TOO_DEEP";
export type DerivedNode = {
    kind: "num";
    value: number;
} | {
    kind: "ref";
    name: string;
} | {
    kind: "neg";
    arg: DerivedNode;
} | {
    kind: "bin";
    op: "+" | "-" | "*" | "/";
    left: DerivedNode;
    right: DerivedNode;
} | {
    kind: "round";
    arg: DerivedNode;
    places: number;
};
/** A parsed derived expectation: the named result, its formula and the data keys it reads. */
export interface DerivedExpectation {
    readonly target: string;
    readonly inputs: readonly string[];
    readonly expr: DerivedNode;
}
/**
 * Parses a derived expectation in the declared grammar.
 *
 * @param source the expected value as written, e.g. "total = price × quantity + shipping"
 * @returns the parsed expectation, or the closed code of why it is not one. Pure.
 */
export declare function parseDerivedExpectation(source: string): DerivedExpectation | DerivedExpectationError;
/**
 * Evaluates a parsed derived expectation over its inputs (numbers from the case or its data set, never the screen).
 *
 * @param d the parsed expectation
 * @param inputs every input by name (lower-cased)
 * @returns the value, or null when an input is missing or not finite, or a division by zero. Pure.
 */
export declare function evaluateDerivedExpectation(d: DerivedExpectation, inputs: Readonly<Record<string, number>>): number | null;
/**
 * The text a derived value is checked as (the one rule: Robotesta's assembly and the kit's `data.derive` both use it):
 * the evaluated number written the shortest way (`String`), after 15 significant digits when the formula does not round
 * (so 0.1 + 0.2 reads 0.3), as is when it does.
 *
 * @param d the parsed expectation. @param inputs every input by name (lower-cased).
 * @returns the text, or null when it cannot be evaluated (an input missing, a division by zero) or would need an exponent. Pure.
 */
export declare function derivedText(d: DerivedExpectation, inputs: Readonly<Record<string, number>>): string | null;
