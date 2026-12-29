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

    it('bounds structural work before allocating the complete object', async () => {
        await expect(parse([Buffer.from('['.repeat(100))])).rejects.toThrow(CodexReadLimit);
    });
});
