import { assertProviderSupported } from '../../src/core/provider-version';

describe('assertProviderSupported', () => {
    it('accepts the current stable Codex line', () => {
        const exec = jest.fn(() => Buffer.from('codex-cli 0.145.0\n'));
        expect(assertProviderSupported('codex', exec, { platform: 'linux' })).toEqual({
            provider: 'codex',
            version: '0.145.0',
        });
        expect(exec).toHaveBeenCalledWith('codex', ['--version'], expect.any(Object));
    });

    // Regression: npm installs `codex` as `codex.cmd` on Windows, and
    // execFileSync can't CreateProcess a `.cmd` shim without a shell — it threw
    // ENOENT here even on a machine where `codex --version` worked fine typed
    // directly. The shim is named by its full path, so the checkout this runs in
    // cannot supply a `codex.cmd` of its own (core/program-path.ts).
    describe('on native Windows', () => {
        const realPlatform = process.platform;
        afterEach(() => {
            Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
        });
        const installed = (file: string) => ({
            env: { PATH: 'C:\\npm', SystemRoot: 'C:\\Windows' },
            isFile: (candidate: string) => candidate.toLowerCase() === `c:\\npm\\${file}`,
        });

        it('runs the version probe through the System32 shell, naming the .cmd shim by its full path', () => {
            Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
            const exec = jest.fn(() => Buffer.from('codex-cli 0.145.0\n'));
            assertProviderSupported('codex', exec, installed('codex.cmd'));
            expect(exec).toHaveBeenCalledWith('"C:\\npm\\codex.cmd" --version', [], expect.objectContaining({
                shell: 'C:\\Windows\\System32\\cmd.exe',
                env: expect.objectContaining({ NoDefaultCurrentDirectoryInExePath: '1' }),
            }));
        });

        it('does not use a shell on non-Windows platforms', () => {
            Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
            const exec = jest.fn(() => Buffer.from('codex-cli 0.145.0\n'));
            assertProviderSupported('codex', exec);
            expect(exec).toHaveBeenCalledWith('codex', ['--version'], expect.objectContaining({ shell: false }));
        });

        // Regression from the fix above: shipping shell:true changed how a
        // GENUINELY missing binary fails. Without a shell it's a spawn-level
        // ENOENT; through cmd.exe the shell itself starts fine and the missing
        // command surfaces as a non-zero exit with this exact stderr text — no
        // ENOENT anywhere. windows-latest CI (no codex installed) caught this:
        // it started reporting "version probe failed" instead of "not
        // installed" the first time shell:true shipped without this branch.
        it('still reports "not installed" when the shell itself says what the shim needs is unknown', () => {
            Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
            const shellNotFound = Object.assign(new Error('Command failed: codex --version'), {
                status: 1,
                stderr: Buffer.from("'node' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"),
            });
            expect(() => assertProviderSupported('codex', () => { throw shellNotFound; }, installed('codex.cmd')))
                .toThrow('Codex is not installed or not available on PATH');
        });
    });

    it.each(['0.145.1', '0.146.0', '1.0.0'])(
        'accepts stable Codex version %s above the minimum',
        (version) => {
            expect(assertProviderSupported(
                'codex',
                () => Buffer.from(`codex-cli ${version}\n`),
            )).toEqual({ provider: 'codex', version });
        },
    );

    it.each([
        ['0.145.0-beta.1', '0.145.0'],
        ['0.172.0-alpha.2', '0.172.0'],
        ['0.172.0+build.1', '0.172.0'],
        ['0.172.0-alpha.2+exp.sha.5114f85', '0.172.0'],
    ])(
        'accepts Codex prerelease/build line %s and returns core %s',
        (line, core) => {
            expect(assertProviderSupported(
                'codex',
                () => Buffer.from(`codex-cli ${line}\n`),
            )).toEqual({ provider: 'codex', version: core });
        },
    );

    it.each([
        [Buffer.from('codex-cli 0.144.9\n'), 'requires Codex >= 0.145.0'],
        [Buffer.from('codex-cli 0.144.9-alpha.1\n'), 'requires Codex >= 0.145.0'],
        [Buffer.from('unknown\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli v0.145.0\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli 0.145\n'), 'could not parse Codex version'],
        [Buffer.from('unexpected-tool 9.9.9\n'), 'could not parse Codex version'],
        [Buffer.from('notice: codex-cli 0.145.0\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli stable 0.145.0\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli 0.145.0 trailing\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli 0.145.0-\n'), 'could not parse Codex version'],
        [Buffer.from('codex-cli 0.145.0+\n'), 'could not parse Codex version'],
    ])('rejects unsupported output without mutation', (output, message) => {
        expect(() => assertProviderSupported('codex', () => output)).toThrow(message);
    });

    it('returns a null version for providers without a version gate', () => {
        const exec = jest.fn();
        expect(assertProviderSupported('claude-code', exec)).toEqual({
            provider: 'claude-code',
            version: null,
        });
        expect(exec).not.toHaveBeenCalled();
    });

    it('accepts the Cursor date-based agent line (Plan C)', () => {
        const exec = jest.fn(() => Buffer.from('2026.09.26-dd393fe\n'));
        expect(assertProviderSupported('cursor', exec, { platform: 'linux' })).toEqual({
            provider: 'cursor',
            version: '2026.09.26',
        });
        expect(exec).toHaveBeenCalledWith('agent', ['--version'], expect.any(Object));
    });

    it.each([
        [Buffer.from('2026.09.25-abc1234\n'), 'requires Cursor >= 2026.09.26'],
        [Buffer.from('2026.09.26\n'), 'could not parse Cursor version'],
        [Buffer.from('v2026.09.26-dd393fe\n'), 'could not parse Cursor version'],
    ])('rejects unsupported Cursor output without mutation', (output, message) => {
        expect(() => assertProviderSupported('cursor', () => output)).toThrow(message);
    });

    it('reports a missing Cursor agent binary distinctly', () => {
        const missing = Object.assign(new Error('spawnSync agent ENOENT'), { code: 'ENOENT' });
        expect(() => assertProviderSupported('cursor', () => { throw missing; }))
            .toThrow('Cursor is not installed or not available on PATH');
    });

    it('reports a missing Codex binary distinctly', () => {
        const missing = Object.assign(new Error('spawnSync codex ENOENT'), { code: 'ENOENT' });
        expect(() => assertProviderSupported('codex', () => { throw missing; }))
            .toThrow('Codex is not installed or not available on PATH');
    });

    it('reports other Codex probe failures distinctly', () => {
        expect(() => assertProviderSupported('codex', () => {
            throw new Error('permission denied');
        })).toThrow('Codex version probe failed: permission denied');
    });

    it('fails loudly for invalid runtime provider input', () => {
        const exec = jest.fn();
        expect(() => assertProviderSupported('invalid' as any, exec))
            .toThrow('Unknown agent target');
        expect(exec).not.toHaveBeenCalled();
    });
});
