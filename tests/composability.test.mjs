import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,cpSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadRegistry,resolveGraph,safePath,hash,validateManifest,json} from '../scripts/composition/protocol.mjs';
import {buildHTML,buildPlan,makeTask,checkTaskFresh} from '../scripts/composition/workflow.mjs';
import {fromDirectory,pack,parseSubmission,inspectSubmission,extract,validatePackage} from '../scripts/composition/interchange.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..','examples/composable-web');
const read=p=>JSON.parse(readFileSync(join(root,p),'utf8'));
const withTemp=fn=>{const temp=mkdtempSync(join(tmpdir(),'lattice-law-'));try{return fn(temp)}finally{rmSync(temp,{recursive:true,force:true})}};
const registry=()=>loadRegistry(root);
const recipe=()=>read('bars.json');
const source=()=>fromDirectory(join(root,'components/renderer.ring'));
const request=()=>read('delegate-ring.json');
test('authoritative and explicit experimental renderers share identical engine and theme hashes',()=>{
 const a=buildHTML(root,recipe()),b=buildHTML(root,read('ring.json'));
 assert.deepEqual(a.lock.components.filter(x=>x.provides!=='renderer@1'),b.lock.components.filter(x=>x.provides!=='renderer@1'));
 assert.notEqual(a.html,b.html);assert.equal(a.html,buildHTML(root,recipe()).html);assert.deepEqual(a.lock,buildHTML(root,recipe()).lock);
});
test('reject missing provider, incompatible contract, cycle, target mismatch, unused selection and unapproved experiment',()=>{
 const r=registry();assert.throws(()=>resolveGraph(r,['unknown@1']),/Unknown/);
 assert.throws(()=>resolveGraph(r,['renderer@1'],{'renderer@1':'signal.synthetic@1.0.0'}),/Missing compatible/);
 assert.throws(()=>resolveGraph(r,['renderer@1'],{'renderer@1':'renderer.ring@1.0.0'}),/not adopted/);
 assert.throws(()=>resolveGraph(r,['renderer@1'],{},'native'),/does not support/);
 assert.throws(()=>resolveGraph(r,['renderer@1'],{'signal@1':'signal.synthetic@1.0.0'}),/Unused/);
 r.components.get('theme.daylight@1.0.0').manifest.requires=['renderer@1'];assert.throws(()=>resolveGraph(r,['renderer@1']),/cycle/);
});
test('delegation supplies only relevant contracts, not engine code or unrelated signal contract',()=>{
 const {task,prompt}=makeTask(root,request());assert.deepEqual(task.contract_hashes.map(x=>x.id),['renderer@1','theme@1']);assert.ok(!prompt.includes('### signal@1'));assert.ok(!prompt.includes('Math.sin(i*.29'));checkTaskFresh(root,task);
 const wrong={...request(),frontier:'CAP-2'};assert.throws(()=>makeTask(root,wrong),/active frontier/);
});
test('lossless source capsule round trip for original renderer including unicode, CRLF and script delimiters',()=>withTemp(temp=>{
 const p=source();p.files[0].text+='\r\n// é 🎵 </script>\r\n';delete p.files[0].sha256;
 const html=pack(p,'<!doctype html><body>Preview</body>');const parsed=parseSubmission(html);assert.equal(parsed.files[0].text,p.files[0].text);
 const out=join(temp,'source');extract(parsed,out);assert.equal(readFileSync(join(out,p.files[0].path),'utf8'),p.files[0].text);assert.deepEqual(JSON.parse(readFileSync(join(out,'component.json'))),p.manifest);assert.throws(()=>extract(parsed,out),/must not exist/);
}));
test('reject path traversal, absolute, windows reserved, case and prefix collisions',()=>{
 for(const p of ['../evil','/etc/passwd','a/../../b','a\\b','C:/abc','foo/CON.js','.git/config','foo/..','foo.'])assert.throws(()=>safePath(p),/Unsafe/);
 const p=source().manifest;assert.throws(()=>validateManifest({...p,files:['index.mjs','INDEX.MJS']}),/Duplicate/);assert.throws(()=>validateManifest({...p,files:['index.mjs','index.mjs/x']}),/collision/);
});
test('reject bad hashes, duplicate file, unexpected file, malformed and duplicate capsules',()=>{
 const p=source();assert.throws(()=>validatePackage({...p,files:[{...p.files[0],sha256:'bad'}]}),/hash mismatch/);
 assert.throws(()=>validatePackage({...p,files:[{...p.files[0],path:'other.js'}]}),/Unexpected/);
 const capsule=pack(p,'<body></body>');assert.throws(()=>parseSubmission(capsule+capsule),/exactly one/);assert.throws(()=>parseSubmission('<html>legacy</html>'),/exactly one/);
});
test('submitted renderer must match delegated identity, scope, dependency list and target',()=>{
 const {task}=makeTask(root,request());const p=source();assert.equal(inspectSubmission(p,task).status,'STRUCTURE_OK');
 assert.throws(()=>inspectSubmission({...p,manifest:{...p.manifest,id:'renderer.other'}},task),/scope mismatch/);
 assert.throws(()=>inspectSubmission({...p,manifest:{...p.manifest,requires:[]}},task),/dependency mismatch/);
});
test('stale source or contract changes are caught against the task binding',()=>withTemp(temp=>{
 cpSync(root,temp,{recursive:true});const {task}=makeTask(temp,request());const f=join(temp,'components/theme.daylight/index.mjs');writeFileSync(f,readFileSync(f,'utf8')+'\n// changed');assert.throws(()=>checkTaskFresh(temp,task),/STALE_TASK/);
}));
test('extraction does not execute submitted JS or preview scripts',()=>withTemp(temp=>{
 const p=source();p.files[0].text='throw new Error("must never execute")';delete p.files[0].sha256;const text=pack(p,'<body><script>throw Error("preview")</script></body>');extract(parseSubmission(text),join(temp,'untrusted'));assert.ok(existsSync(join(temp,'untrusted/index.mjs')));
}));
