/**
 * The few ESLint shapes the rules use, typed locally so the kit ships no type dependency
 * (ESLint 8.57+ flat config, or ESLint 9; both pass these shapes).
 */
export interface AstNode {
  type: string;
  loc?: { start: { line: number }; end: { line: number } };
  [key: string]: unknown;
}

interface AstComment {
  value: string;
  loc?: { start: { line: number }; end: { line: number } } | null;
}

export interface RuleContext {
  report(descriptor: { node: AstNode; messageId: string; data?: Record<string, string> }): void;
  options: unknown[];
  filename?: string;
  getFilename?(): string;
  sourceCode?: { getAllComments(): AstComment[] };
  getSourceCode?(): { getAllComments(): AstComment[] };
}

export interface RuleModule {
  meta: {
    type: "problem" | "suggestion";
    docs: { description: string };
    messages: Record<string, string>;
    schema: unknown[];
  };
  create(context: RuleContext): Record<string, (node: AstNode) => void>;
}

export function child(node: AstNode, key: string): AstNode | null {
  const v = node[key];
  return v !== null && typeof v === "object" && typeof (v as AstNode).type === "string" ? (v as AstNode) : null;
}

export function children(node: AstNode, key: string): AstNode[] {
  const v = node[key];
  return Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object") as AstNode[]) : [];
}

/** The property name of `a.b` / `a["b"]`, or null. */
export function memberName(node: AstNode | null): string | null {
  if (!node || node.type !== "MemberExpression") return null;
  const prop = child(node, "property");
  if (!prop) return null;
  if (prop.type === "Identifier" && node.computed !== true) return prop.name as string;
  if (prop.type === "Literal" && typeof prop.value === "string") return prop.value;
  return null;
}

/** The text of a string literal or an expression-free template literal, or null. */
export function staticString(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  // TypeScript wrappers (`'x' as string`, `'x'!`, `'x' satisfies string`) hide the literal.
  if (node.type === "TSAsExpression" || node.type === "TSNonNullExpression" || node.type === "TSSatisfiesExpression") return staticString(child(node, "expression"));
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && children(node, "expressions").length === 0) {
    const q = children(node, "quasis")[0];
    const cooked = (q?.value as { cooked?: unknown } | undefined)?.cooked;
    return typeof cooked === "string" ? cooked : null;
  }
  return null;
}

export function fileName(context: RuleContext): string {
  return context.filename ?? context.getFilename?.() ?? "";
}

export function comments(context: RuleContext): AstComment[] {
  return (context.sourceCode ?? context.getSourceCode?.())?.getAllComments() ?? [];
}
