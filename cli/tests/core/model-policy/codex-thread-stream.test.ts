import { CodexReadLimit, dispatchReader } from '../../../src/core/model-policy/codex-thread-stream';

function parse(parts: Buffer[], child = false): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const read = dispatchReader(() => child, resolve, reject);
        for (const part of parts) read(part);
    });
}

describe('Codex dispatch JSONL projection', () => {
    it('preserves split UTF-8, escapes and final phase, even when type follows text', async () => {
        const items = [{ text: 'revisión ✨ "é"\n', phase: 'final_answer', type: 'agentMessage' }];
        const wire = { result: { thread: { turns: [{ items, durationMs: 12345 }] } }, id: 3 };
        const bytes = Buffer.from(JSON.stringify(wire) + '\r\n');
        expect(await parse(Array.from(bytes, n => Buffer.of(n)), true)).toEqual(wire);
    });

    it.each([
        '{"id":2,"result":{},"id":2}',
        '{"id":2,"result":{},"ignored":[1,]}',
        '{"id":2,"result":{"thread":{"turns":[]}}',
        '{"id":2,"result":{}}trailing',
        '{"id":2,"result":{}}{}',
    ])('never accepts malformed evidence %s', async wire => {
        await expect(parse([Buffer.from(wire + '\n')])).rejects.toThrow(/invalid data/);
    });

    it('rejects invalid UTF-8 even in a discarded field', async () => {
        await expect(parse([Buffer.from('{"ignored":"'), Buffer.of(255), Buffer.from('"}\n')])).rejects.toThrow(/invalid data/);
    });

    it.each(['\u000b', '\u000c', '\u00a0', '\ufeff'])('rejects non-JSON whitespace %j even at chunk boundaries', async space => {
        const error = '{"id":2,"error":{"code":-32600,"message":"thread not loaded"}}';
        for (const wire of [space + error, error.replace('2,', '2,' + space), error + space]) {
            await expect(parse(Array.from(Buffer.from(wire + '\n'), n => Buffer.of(n)))).rejects.toThrow(/invalid data/);
        }
    });

    it('preserves escaped quotes, backslashes, non-ASCII spaces and surrogate pairs across blocks', async () => {
        const text = ('"\\\u00a0\ufeff🙂\n').repeat(40000);
        const result = { thread: { turns: [{ items: [{ type: 'agentMessage', text }] }] } };
        const bytes = Buffer.from(JSON.stringify({ result }) + '\n');
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 137) chunks.push(bytes.subarray(i, i + 137));
        expect(await parse(chunks, true)).toEqual({ result });
    });

    it('enforces numeric limits on discarded error data too', async () => {
        const wire = '{"id":2,"error":{"code":-32600,"message":"thread not loaded","data":' + '1'.repeat(129) + '}}\n';
        await expect(parse([Buffer.from(wire)])).rejects.toThrow(CodexReadLimit);
    });

    it('bounds structural work before allocating the complete object', async () => {
        await expect(parse([Buffer.from('['.repeat(100))])).rejects.toThrow(CodexReadLimit);
    });
});
