// Only the dispatch reader needs full-history thread/read. Parse every frame
// through its final byte, but never accumulate the controller's conversation.
import Parser from 'stream-json/Parser';

type Shape = true | { [key: string]: Shape } | [Shape];
const parentItem: Shape = {
    id: true, type: true, kind: true, agentPath: true, agentThreadId: true,
    tool: true, status: true, senderThreadId: true, receiverThreadIds: [true], prompt: true,
};
const childItem: Shape = { type: true, phase: true, text: true, content: [{ type: true, text: true }] };

function envelope(child: boolean): Shape {
    return {
        id: true, error: { code: true, message: true },
        result: { thread: {
            id: true, path: true, parentThreadId: true,
            source: { subAgent: { thread_spawn: { parent_thread_id: true, agent_path: true } } },
            turns: [{ id: true, rootTurnId: true, status: true, durationMs: true, itemsView: true,
                items: [child ? childItem : parentItem] }],
        } },
    };
}

export class CodexReadLimit extends Error {}

// Independently bound the wire, allocations and depth. A few giant tool
// outputs and a million tiny items are very different memory workloads.
const MAX_QUERY_BYTES = 512 * 1024 * 1024;
const MAX_FIELDS = 300000;
const MAX_CHARS = 8 * 1024 * 1024;
type Frame = { shape?: Shape; key: string; values: unknown[] | Record<string, unknown> };
type Token = { name: string; value?: string };

class Projection {
    private readonly stack: Frame[] = [];
    private chars = 0;
    private fields = 0;
    private text = '';
    private readonly blocks: string[] = [];
    private cap = 0;
    private header = false;
    private limit = '';
    result: unknown;

    constructor(private readonly root: Shape) {}

    private selected(): Shape | undefined {
        const top = this.stack.at(-1);
        if (!top) return this.root;
        const { shape, key } = top;
        if (!shape || shape === true) return undefined;
        if (Array.isArray(top.values)) return Array.isArray(shape) ? shape[0] : undefined;
        if (!Array.isArray(shape) && Object.hasOwn(shape, key)) return shape[key];
        return undefined;
    }

    private put(value: unknown): void {
        if (!this.selected()) return;
        if (++this.fields > MAX_FIELDS) throw new CodexReadLimit('more than 300000 evidence fields');
        const top = this.stack.at(-1);
        if (!top) this.result = value;
        else if (Array.isArray(top.values)) top.values.push(value);
        else {
            if (Object.hasOwn(top.values, top.key)) throw new Error('duplicate response field');
            top.values[top.key] = value;
        }
    }

    // Flatten in bounded blocks: one token per escaped character would
    // otherwise keep millions of intermediate strings alive until endString.
    // Copy UTF-16 verbatim so short IDs don't pin the original wire buffer.
    private flush(): void {
        if (this.text) this.blocks.push(Buffer.from(this.text, 'utf16le').toString('utf16le'));
        this.text = '';
    }

    token({ name, value }: Token): void {
        switch (name) {
            case 'startObject':
            case 'startArray': {
                if (this.stack.length >= 96) throw new CodexReadLimit('JSON nesting exceeds 96 levels');
                const values = name === 'startArray' ? [] : Object.create(null);
                const shape = this.selected();
                this.put(values);
                this.stack.push({ shape, values, key: '' });
                break;
            }
            case 'endObject':
            case 'endArray':
                this.stack.pop();
                break;
            case 'startKey':
            case 'startNumber':
            case 'startString': {
                this.text = '';
                const top = this.stack.at(-1);
                // dispatchIdOf only inspects the exact first line. Keep more
                // than its maximum length, so a long non-header stays invalid.
                this.header = name === 'startString' && top?.shape === parentItem && top.key === 'prompt';
                if (name === 'startKey') {
                    this.cap = 1024;
                    this.limit = 'JSON key exceeds 1024 characters';
                } else if (name === 'startNumber') {
                    this.cap = 128;
                    this.limit = 'number exceeds 128 characters';
                } else if (!this.selected()) {
                    this.cap = -1;
                } else {
                    this.cap = this.header ? 128 : MAX_CHARS - this.chars;
                    this.limit = 'evidence text exceeds 8 Mi characters';
                    if (this.cap <= 0) throw new CodexReadLimit(this.limit);
                }
                break;
            }
            case 'stringChunk':
            case 'numberChunk':
                if (value!.length > this.cap && !this.header && this.cap >= 0) throw new CodexReadLimit(this.limit);
                if (this.cap > 0) {
                    const part = value!.slice(0, this.cap);
                    this.text += part;
                    this.cap -= part.length;
                    if (this.text.length >= 4096) this.flush();
                }
                break;
            case 'endKey':
                this.stack.at(-1)!.key = this.text;
                break;
            case 'endString':
                if (this.cap < 0) break;
                this.flush();
                this.text = this.blocks.join('');
                this.blocks.length = 0;
                this.chars += this.text.length;
                if (this.chars > MAX_CHARS) throw new CodexReadLimit(this.limit);
                this.put(this.text);
                break;
            case 'endNumber': this.put(Number(this.text)); break;
            case 'trueValue': this.put(true); break;
            case 'falseValue': this.put(false); break;
            case 'nullValue': this.put(null); break;
            default: throw new Error('unexpected JSON token');
        }
    }
}

// stream-json also accepts JavaScript whitespace outside strings. Such a
// frame must never turn a corrupt error response into permission to declare.
function whitespaceGuard() {
    let quoted = false;
    let escaped = false;
    return (text: string): void => {
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (escaped) escaped = false;
            else if (ch === '"') quoted = !quoted;
            else if (quoted) escaped = ch === '\\';
            else if (/[^\S \t\r\n]/.test(ch)) throw new Error('invalid JSON whitespace');
        }
    };
}

/** One parser per JSONL message. Deliver only on successful parser EOF. */
export function dispatchReader(isChild: () => boolean, receive: (value: unknown) => void, fail: (error: Error) => void) {
    let bytes = 0;
    let parser: Parser | undefined;
    const checkWhitespace = whitespaceGuard();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const reject = (error: unknown) => fail(error instanceof CodexReadLimit ? error : new Error('Codex protocol returned invalid data'));
    function open(): Parser {
        const projection = new Projection(envelope(isChild()));
        const stream = new Parser({ packValues: false, decodeStrings: false });
        stream.on('data', (token: Token) => projection.token(token));
        stream.once('error', reject);
        stream.once('end', () => {
            try { receive(projection.result); } catch (error) { reject(error); }
        });
        return stream;
    }
    return (chunk: Buffer): void => {
        try {
            bytes += chunk.length;
            if (bytes > MAX_QUERY_BYTES) throw new CodexReadLimit('query exceeds 512 MiB');
            let start = 0;
            while (start < chunk.length) {
                const end = chunk.indexOf(10, start);
                const text = decoder.decode(chunk.subarray(start, end < 0 ? undefined : end), { stream: end < 0 });
                checkWhitespace(text);
                if (parser || text.trim()) (parser ??= open()).write(text);
                if (end < 0) return;
                parser?.end();
                parser = undefined;
                start = end + 1;
            }
        } catch (error) { reject(error); }
    };
}
