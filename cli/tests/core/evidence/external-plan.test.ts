import { symlinkTest } from '../../helpers/platform';
import fs from 'fs';
import { spawnSync } from 'child_process';
import { resumeRun } from '../../../src/core/audit/binding';
import path from 'path';
import { initBoundJournal, readJournal } from '../../../src/core/journal/store';
import { PLAN_FILES, PLAN } from '../../helpers/capsule-fixture';
import { consumeVerdict } from '../../../src/core/evidence/dispatch-store';
import { accreditReview, cliEnv, CLI, makeNativeRepo, runCli } from '../../helpers/native-fixture';
import { previewPackage, importPackage, loadExternal } from '../../../src/core/evidence/external-plan';
import { validatePlanFile } from '../../../src/core/plan/validate';

const plan = '**Modo de ejecución:** desatendido\n' + PLAN_FILES[PLAN];
const doc = {path: 'docs/design.md', text: PLAN_FILES['docs/design.md']};
const pkg = { plan, documents: [doc] };
describe('external approval', () => {
    it('checks relative command shape at preview and executability only at import', () => {
        const withProgram = (program: string) => ({ ...pkg, plan: plan.replace('"npm"', JSON.stringify(program)) });
        expect(() => previewPackage(withProgram('../bin/check'))).toThrow();
        const input = withProgram('bin/check');
        const { bundleDigest } = previewPackage(input);
        const repo = makeNativeRepo({negotiated:true, branch:'feature'});
        try {
            repo.commit({'src/dep.ts': PLAN_FILES['src/dep.ts'], 'docs/history/unrelated-history.md':'unrelated history'}, 'feat: sources');
            expect(() => importPackage(repo.root,repo.runId,'feature',bundleDigest,input)).toThrow();
        } finally { repo.cleanup(); }
    });
    it('rejects extra, repeated, invalid and changed documents', () => {
        const {bundleDigest} = previewPackage(pkg);
        for (const documents of [[doc,doc], [{...doc,path:'../escape.md'}], [{...doc,path:'x.md'}], [{...doc,text:'x'}]]) {
            expect(() => previewPackage({plan,documents})).toThrow();
        }
        expect(previewPackage({plan,documents:[{...doc,text:doc.text+' '}]}).bundleDigest).not.toBe(bundleDigest);
    });
    it('checks limits, unsafe names, duplicate aliases, progress markers and document ordering', () => {
        const history = {path:'docs/history/unrelated-history.md',text:'unrelated history'};
        expect(previewPackage({plan, documents:[doc, history]}).bundleDigest)
            .toEqual(previewPackage({plan, documents:[history, doc]}).bundleDigest);
        for (const invalid of [{...doc,text:doc.text+'x'.repeat(1048577)}, {...doc,path:'.awm/plan.md'}, {...doc,text:doc.text+'\0'}]) {
            expect(() => previewPackage({plan,documents:[invalid]})).toThrow();
        }
        expect(() => previewPackage({...pkg,plan:plan+'\n<!-- awm-qa-complete -->'})).toThrow();
        expect(() => previewPackage({plan,documents:[doc,{...doc,path:doc.path.toUpperCase()}]})).toThrow();
    });
    it('previews without a run and rejects malformed stdin or incomplete arguments', () => {
        const repo = makeNativeRepo();
        try {
            const args = ['cycle','import-plan','--preview'];
            const malformed = Buffer.from(JSON.stringify(pkg));
            malformed[malformed.indexOf('Contract')] = 0xff;
            expect(spawnSync(process.execPath,[CLI,...args],{cwd:repo.root,env:cliEnv(),input:malformed}).status).toBe(1);
            const result = runCli(args, repo.root, JSON.stringify(pkg));
            const oversized = runCli(args,repo.root,JSON.stringify(pkg)+' '.repeat(16 * 1024 * 1024));
            expect(oversized.stderr).toContain('16 MiB');
            expect(JSON.parse(result.stdout)).toMatchObject({bundleDigest:previewPackage(pkg).bundleDigest});
            expect(runCli(args,repo.root,'{"plan":"a",'+JSON.stringify(pkg).slice(1)).status).not.toBe(0);
            expect(runCli(['cycle','import-plan','--run',repo.runId,'--ref','--digest','x'],repo.root,JSON.stringify(pkg)).status).not.toBe(0);
        } finally {repo.cleanup();}
    });
    symlinkTest('refuses linked state when an external binding already exists', () => {
        const repo = makeNativeRepo({negotiated:true, branch:'feature'});
        try {
            const { root, runId } = repo;
            repo.commit({'src/dep.ts': PLAN_FILES['src/dep.ts'], 'docs/history/unrelated-history.md':'unrelated history'}, 'feat: sources');
            importPackage(root, runId, 'feature', previewPackage(pkg).bundleDigest, pkg);
            const state = path.join(root, '.awm');
            fs.renameSync(state, path.join(root, 'moved'));
            fs.symlinkSync('moved', state, 'dir');
            expect(() => loadExternal(root, runId)).toThrow(expect.objectContaining({code:'unsafe-path'}));
        } finally { repo.cleanup(); }
    });
    it('binds idempotently, checks version and never falls back to a local namesake', () => {
        const repo = makeNativeRepo({negotiated:true, branch:'feature'});
        try {
            const {root,runId} = repo;
            repo.commit({'src/dep.ts': PLAN_FILES['src/dep.ts'], 'docs/history/unrelated-history.md':'unrelated history'}, 'feat: local sources');
            const {bundleDigest} = previewPackage(pkg);
            const bind = (digest:string) => importPackage(root,runId,'helix:p@1',digest,pkg);
            expect(() => bind('0'.repeat(64))).toThrow();
            expect(() => importPackage(root,runId,'sk-private',bundleDigest,pkg)).toThrow();
            const cli = runCli(['cycle','import-plan','--run',runId,'--ref','helix:p@1','--digest',bundleDigest],root,JSON.stringify(pkg));
            expect(cli.status).toBe(0);
            const {planPath} = JSON.parse(cli.stdout);
            expect(JSON.parse(runCli(['cycle','resume','--run',runId,'--status-only'],root).stdout)).toMatchObject({planPath,bundleDigest});
            const ext = bind(bundleDigest);
            expect(JSON.parse(cli.stdout)).toMatchObject({runId,planPath:ext.planPath,bundleDigest});
            const link = path.join(root,'copy');
            fs.linkSync(path.join(root,ext.documents.get(doc.path)!.path),link);
            try { expect(() => bind(bundleDigest)).toThrow(); } finally { fs.unlinkSync(link); }
            const foreign = ext.planPath.replace(runId, 'dfbf561c-3a01-44cb-9880-ab99dd9e91df');
            expect(validatePlanFile(foreign,root).state).toBe('invalid');
            expect(() => importPackage(root,runId,'other',bundleDigest,pkg)).toThrow();
            expect(bind(bundleDigest).planPath).toBe(ext.planPath);
            const report = validatePlanFile(ext.planPath, root);
            if (report.state !== 'valid') throw new Error('expected valid imported plan');
            initBoundJournal(root, 'feature', {path:ext.planPath, executionMode:'desatendido', digest:report.planDigest,
                schema:report.schema, executionDigest:report.executionDigest, executionIdentitySchema:'awm-plan-execution/v1',
                boundAt:new Date().toISOString()}, report);
            expect(readJournal(root,'feature').state?.planBinding?.executionDigest).toEqual(report.executionDigest);
            const source = ext.documents.get(doc.path)!;
            expect(path.basename(source.path)).toMatch(/^[0-9a-f]{64}$/);
            fs.mkdirSync(path.dirname(path.join(root,doc.path)),{recursive:true});
            fs.writeFileSync(path.join(root,doc.path),doc.text);
            let dispatch = '';
            accreditReview(root, runId, {role:'fidelity', before: id => { dispatch = id; }});
            expect(consumeVerdict(root,runId,dispatch).acceptedAsVerdict).toBe(true);
            const approved = path.join(root,source.path);
            fs.unlinkSync(approved);
            fs.linkSync(path.join(root,doc.path),approved);
            expect(() => loadExternal(root,runId)).toThrow();
            fs.unlinkSync(approved);
            fs.writeFileSync(approved,doc.text+' ');
            expect(() => resumeRun(root,runId)).toThrow();
            expect(consumeVerdict(root,runId,dispatch).acceptedAsVerdict).toBe(false);
            expect(()=>loadExternal(root,runId)).toThrow();
            expect(validatePlanFile(ext.planPath,root).state).toBe('invalid');
            fs.rmSync(path.dirname(path.join(root,ext.planPath)),{recursive:true});
            expect(() => loadExternal(root,runId)).toThrow();
        } finally {repo.cleanup();}
    });
});
