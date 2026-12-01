/**
 * The few ESLint shapes the rules use, typed locally so the kit ships no type dependency
 * (ESLint 8.57+ flat config, or ESLint 9; both pass these shapes).
 */
export interface AstNode {
    type: string;
    loc?: {
        start: {
            line: number;
        };
        end: {
            line: number;
        };
    };
    [key: string]: unknown;
}
interface AstComment {
    value: string;
    loc?: {
        start: {
            line: number;
        };
        end: {
            line: number;
        };
    } | null;
}
export interface RuleContext {
    report(descriptor: {
        node: AstNode;
        messageId: string;
        data?: Record<string, string>;
    }): void;
    options: unknown[];
    filename?: string;
    getFilename?(): string;
    sourceCode?: {
        getAllComments(): AstComment[];
    };
    getSourceCode?(): {
        getAllComments(): AstComment[];
    };
}
export interface RuleModule {
    meta: {
        type: "problem" | "suggestion";
        docs: {
            description: string;
        };
        messages: Record<string, string>;
        schema: unknown[];
    };
    create(context: RuleContext): Record<string, (node: AstNode) => void>;
}
export declare function child(node: AstNode, key: string): AstNode | null;
export declare function children(node: AstNode, key: string): AstNode[];
/** The property name of `a.b` / `a["b"]`, or null. */
export declare function memberName(node: AstNode | null): string | null;
/** The text of a string literal or an expression-free template literal, or null. */
export declare function staticString(node: AstNode | null | undefined): string | null;
export declare function fileName(context: RuleContext): string;
export declare function comments(context: RuleContext): AstComment[];
export {};
