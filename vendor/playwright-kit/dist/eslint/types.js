export function child(node, key) {
    const v = node[key];
    return v !== null && typeof v === "object" && typeof v.type === "string" ? v : null;
}
export function children(node, key) {
    const v = node[key];
    return Array.isArray(v) ? v.filter((x) => x !== null && typeof x === "object") : [];
}
/** The property name of `a.b` / `a["b"]`, or null. */
export function memberName(node) {
    if (!node || node.type !== "MemberExpression")
        return null;
    const prop = child(node, "property");
    if (!prop)
        return null;
    if (prop.type === "Identifier" && node.computed !== true)
        return prop.name;
    if (prop.type === "Literal" && typeof prop.value === "string")
        return prop.value;
    return null;
}
/** The text of a string literal or an expression-free template literal, or null. */
export function staticString(node) {
    if (!node)
        return null;
    // TypeScript wrappers (`'x' as string`, `'x'!`, `'x' satisfies string`) hide the literal.
    if (node.type === "TSAsExpression" || node.type === "TSNonNullExpression" || node.type === "TSSatisfiesExpression")
        return staticString(child(node, "expression"));
    if (node.type === "Literal" && typeof node.value === "string")
        return node.value;
    if (node.type === "TemplateLiteral" && children(node, "expressions").length === 0) {
        const q = children(node, "quasis")[0];
        const cooked = q?.value?.cooked;
        return typeof cooked === "string" ? cooked : null;
    }
    return null;
}
export function fileName(context) {
    return context.filename ?? context.getFilename?.() ?? "";
}
export function comments(context) {
    return (context.sourceCode ?? context.getSourceCode?.())?.getAllComments() ?? [];
}
