// The small declared grammar of a derived expected value, e.g. `total = price * quantity + shipping` (U-T2-S1-36,
// VISION §7.2, §19), and its text (U-T2-S1-26 slice 5). It lives in the kit because a test reads it at run time
// (`data.derive(...)`, testData.ts) and Robotesta reads it when it writes and checks a test
// (services/api/src/explorer/derivedExpectation.ts re-exports it): one grammar, one text rule, in one place.
// A derived expectation never comes from the app: its formula comes from the story or a person, its inputs are named
// data keys of the case or its data set, never read off the screen.
//
// GRAMMAR (closed; anything else is refused with a code):
//   derived    := name "=" expr
//   expr       := term (("+" | "-") term)*
//   term       := factor (("*" | "×" | "/" | "÷") factor)*
//   factor     := number | name | "(" expr ")" | "-" factor | "round(" expr "," digits ")"
//   number     := digits ("." digits)?            (no exponent, no thousands separator, no currency sign)
//   name       := [a-z_][a-z0-9_.]{0,63}          (a data key; case-insensitive, compared lower-cased; not
//                                                  __proto__, constructor or prototype)
// Rounding is explicit (round(x, n): half away from zero to n decimals, 0..6). No dates, currencies or locale formats yet:
// those stay "needs a person" until the grammar grows (VISION §19 lists them as open).
/** The longest formula accepted (characters). */
const DERIVED_EXPECTATION_MAX = 300;
const MAX_DEPTH = 32;
const NAME = /^[a-z_][a-z0-9_.]{0,63}$/;
/** Names an object's prototype answers to: refused as data keys, so no input is ever lost to (or read from) it. */
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);
function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (/\s/.test(c)) {
            i += 1;
            continue;
        }
        if (/[0-9]/.test(c)) {
            const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i));
            out.push({ t: "num", v: Number(m[0]) });
            i += m[0].length;
            continue;
        }
        if (/[a-zA-Z_]/.test(c)) {
            const m = /^[a-zA-Z_][a-zA-Z0-9_.]*/.exec(src.slice(i));
            const name = m[0].toLowerCase();
            if (!NAME.test(name) || RESERVED_NAMES.has(name))
                return "DERIVED_BAD_TOKEN";
            out.push({ t: "name", v: name });
            i += m[0].length;
            continue;
        }
        if ("+-*/()=,×÷".includes(c)) {
            out.push({ t: "op", v: c === "×" ? "*" : c === "÷" ? "/" : c });
            i += 1;
            continue;
        }
        return "DERIVED_BAD_TOKEN";
    }
    return out;
}
/**
 * Parses a derived expectation in the declared grammar.
 *
 * @param source the expected value as written, e.g. "total = price × quantity + shipping"
 * @returns the parsed expectation, or the closed code of why it is not one. Pure.
 */
export function parseDerivedExpectation(source) {
    // A final full stop ends the sentence; it is not part of the last data key.
    const text = source.trim().replace(/\.$/, "").trimEnd();
    if (text.length === 0)
        return "DERIVED_EMPTY";
    if (text.length > DERIVED_EXPECTATION_MAX)
        return "DERIVED_TOO_LONG";
    const tokenized = tokenize(text);
    if (typeof tokenized === "string")
        return tokenized;
    const tokens = tokenized;
    if (tokens.length < 3 || tokens[0].t !== "name" || tokens[1].t !== "op" || tokens[1].v !== "=")
        return "DERIVED_NO_TARGET";
    let pos = 2;
    const inputs = new Set();
    const peek = () => tokens[pos];
    const isOp = (v) => peek()?.t === "op" && peek().v === v;
    let failure = null;
    const fail = (code) => { failure ??= code; return { kind: "num", value: 0 }; };
    function expr(depth) {
        if (depth > MAX_DEPTH)
            return fail("DERIVED_TOO_DEEP");
        let left = term(depth);
        while (isOp("+") || isOp("-")) {
            const op = tokens[pos++].v;
            left = { kind: "bin", op, left, right: term(depth) };
        }
        return left;
    }
    function term(depth) {
        let left = factor(depth);
        while (isOp("*") || isOp("/")) {
            const op = tokens[pos++].v;
            left = { kind: "bin", op, left, right: factor(depth) };
        }
        return left;
    }
    function factor(depth) {
        const tok = peek();
        if (!tok)
            return fail("DERIVED_BAD_SYNTAX");
        if (tok.t === "num") {
            pos += 1;
            return { kind: "num", value: tok.v };
        }
        if (tok.t === "op" && tok.v === "-") {
            pos += 1;
            return { kind: "neg", arg: factor(depth + 1) };
        }
        if (tok.t === "op" && tok.v === "(") {
            pos += 1;
            const inner = expr(depth + 1);
            if (!isOp(")"))
                return fail("DERIVED_BAD_SYNTAX");
            pos += 1;
            return inner;
        }
        if (tok.t === "name" && tok.v === "round" && tokens[pos + 1]?.t === "op" && tokens[pos + 1].v === "(") {
            pos += 2;
            const arg = expr(depth + 1);
            if (!isOp(","))
                return fail("DERIVED_BAD_ROUND");
            pos += 1;
            const places = peek();
            if (!places || places.t !== "num" || !Number.isInteger(places.v) || places.v < 0 || places.v > 6)
                return fail("DERIVED_BAD_ROUND");
            pos += 1;
            if (!isOp(")"))
                return fail("DERIVED_BAD_ROUND");
            pos += 1;
            return { kind: "round", arg, places: places.v };
        }
        // `round` is reserved: it is only the function.
        if (tok.t === "name" && tok.v !== "round") {
            pos += 1;
            inputs.add(tok.v);
            return { kind: "ref", name: tok.v };
        }
        return fail("DERIVED_BAD_SYNTAX");
    }
    const tree = expr(0);
    if (failure !== null)
        return failure;
    if (pos !== tokens.length)
        return "DERIVED_BAD_SYNTAX";
    const target = tokens[0].v;
    if (inputs.has(target) || target === "round")
        return "DERIVED_BAD_SYNTAX";
    return { target, inputs: [...inputs].sort(), expr: tree };
}
/**
 * Half away from zero to `places` decimals, on the decimal digits as written (an exponent shift, not a binary
 * multiplication: round(1.005, 2) is 1.01).
 */
function roundTo(x, places) {
    const shifted = Math.round(Number(`${Math.abs(x)}e${places}`));
    return Math.sign(x) * Number(`${shifted}e-${places}`);
}
/**
 * Evaluates a parsed derived expectation over its inputs (numbers from the case or its data set, never the screen).
 *
 * @param d the parsed expectation
 * @param inputs every input by name (lower-cased)
 * @returns the value, or null when an input is missing or not finite, or a division by zero. Pure.
 */
export function evaluateDerivedExpectation(d, inputs) {
    const ev = (n) => {
        switch (n.kind) {
            case "num": return n.value;
            case "ref": {
                const v = inputs[n.name];
                return typeof v === "number" && Number.isFinite(v) ? v : null;
            }
            case "neg": {
                const v = ev(n.arg);
                return v === null ? null : -v;
            }
            case "round": {
                const v = ev(n.arg);
                return v === null ? null : roundTo(v, n.places);
            }
            case "bin": {
                const a = ev(n.left);
                const b = ev(n.right);
                if (a === null || b === null)
                    return null;
                if (n.op === "/" && b === 0)
                    return null;
                return n.op === "+" ? a + b : n.op === "-" ? a - b : n.op === "*" ? a * b : a / b;
            }
        }
    };
    return ev(d.expr);
}
/** Whether the formula rounds anywhere (a `round(...)` call). */
function rounds(n) {
    switch (n.kind) {
        case "round": return true;
        case "neg": return rounds(n.arg);
        case "bin": return rounds(n.left) || rounds(n.right);
        default: return false;
    }
}
/**
 * The text a derived value is checked as (the one rule: Robotesta's assembly and the kit's `data.derive` both use it):
 * the evaluated number written the shortest way (`String`), after 15 significant digits when the formula does not round
 * (so 0.1 + 0.2 reads 0.3), as is when it does.
 *
 * @param d the parsed expectation. @param inputs every input by name (lower-cased).
 * @returns the text, or null when it cannot be evaluated (an input missing, a division by zero) or would need an exponent. Pure.
 */
export function derivedText(d, inputs) {
    const evaluated = evaluateDerivedExpectation(d, inputs);
    if (evaluated === null)
        return null;
    const value = rounds(d.expr) ? evaluated : Number(evaluated.toPrecision(15));
    const text = String(value);
    if (!Number.isFinite(value) || /e/i.test(text))
        return null;
    return text;
}
