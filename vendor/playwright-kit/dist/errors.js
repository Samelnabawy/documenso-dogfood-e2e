export class KitError extends Error {
    code;
    /** @param detail identifiers only (a host, a NAME, a line number), never a value. */
    constructor(code, detail) {
        super(detail ? `${code}: ${detail}` : code);
        this.name = "KitError";
        this.code = code;
    }
}
