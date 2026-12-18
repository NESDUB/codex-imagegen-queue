// Inert, UTF-8 source interchange. Import never evaluates submitted code.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, renameSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { validateManifest, requireThat, hash, json, readWithin, safePath, refOf } from './protocol.mjs';
const OPEN='<script type="application/json" id="lattice-source-v1">';
const CLOSE='</script>';
const LIMIT=8*1024*1024;
export function validatePackage(p) {
  requireThat(p?.schema_version===1,'Unsupported source capsule version');
  const m=validateManifest(p.manifest);
  requireThat(m.lifecycle==='experimental','External submissions must be experimental');
  requireThat(Array.isArray(p.files)&&p.files.length===m.files.length,'Source file count mismatch');
  const seen=new Set();let size=0;
  for(const f of p.files){
    safePath(f.path);requireThat(m.files.includes(f.path)&&!seen.has(f.path),'Unexpected or duplicate file: '+f.path);seen.add(f.path);
    requireThat(typeof f.text==='string' && Buffer.from(f.text,'utf8').toString('utf8')===f.text,'Source must be valid UTF-8 text');
    const bytes=Buffer.from(f.text);size+=bytes.length;requireThat(size<=LIMIT,'Source size limit exceeded');
    if(f.sha256!==undefined)requireThat(f.sha256===hash(bytes),'Source hash mismatch: '+f.path);
  }
  return p;
}
export function fromDirectory(dir) {
  const m=validateManifest(JSON.parse(readWithin(dir,'component.json')));
  return validatePackage({schema_version:1,manifest:m,files:m.files.map(path=>{
    const bytes=readWithin(dir,path),text=bytes.toString('utf8');requireThat(Buffer.from(text).equals(bytes),'Binary/non-UTF8 source unsupported: '+path);return {path,text,sha256:hash(bytes)};
  })});
}
export function pack(p,preview) {
  validatePackage(p);requireThat(!preview.includes('id="lattice-source-v1"') && !preview.includes(OPEN),'Preview already contains a capsule');
  // JSON escapes '<' to prevent raw script-end sequences inside submitted text.
  const capsule=json({...p,files:p.files.map(f=>({...f,sha256:hash(f.text)}))}).replace(/</g,'\\u003c');
  requireThat(Buffer.byteLength(capsule)<=LIMIT*4,'Encoded capsule too large');
  const block=`\n${OPEN}\n${capsule}${CLOSE}\n`;
  requireThat(/<\/body\s*>/i.test(preview),'Preview must have an explicit closing body tag');
  const at=preview.toLowerCase().lastIndexOf('</body');return preview.slice(0,at)+block+preview.slice(at);
}
export function parseSubmission(text) {
  requireThat(Buffer.byteLength(text)<=LIMIT*5,'Submission too large');
  if(text.trimStart().startsWith('{'))return validatePackage(JSON.parse(text));
  const i=text.indexOf(OPEN);requireThat(i>=0 && text.indexOf(OPEN,i+OPEN.length)<0,'Expected exactly one canonical lattice-source-v1 capsule');
  const end=text.indexOf(CLOSE,i+OPEN.length);requireThat(end>=0,'Unclosed source capsule');
  const raw=text.slice(i+OPEN.length,end);requireThat(!raw.includes('<'),'Capsule must escape literal < as \\u003c');
  return validatePackage(JSON.parse(raw));
}
export function inspectSubmission(p,task) {
  validatePackage(p);const m=p.manifest;
  if(task){
    requireThat(task.schema_version===1&&task.component,'Invalid delegation task');
    const e=task.component;
    for(const k of ['id','version','provides','kind']) requireThat(m[k]===e[k],`Task scope mismatch: ${k}`);
    requireThat(JSON.stringify([...m.requires].sort())===JSON.stringify([...e.requires].sort()),'Task dependency mismatch');
    requireThat(m.targets.length===1&&m.targets[0]===task.target,'Task target mismatch');
  }
  return {status:'STRUCTURE_OK',component:refOf(m),scope:task?'matches task metadata':'not compared to task',files:p.files.map(f=>({path:f.path,sha256:hash(f.text),bytes:Buffer.byteLength(f.text)})),limitations:'Metadata and source integrity only; no execution, semantic compatibility or safety certification.'};
}
export function extract(p,dest) {
  validatePackage(p);const out=resolve(dest);requireThat(!existsSync(out),'Extraction destination must not exist');
  const parent=dirname(out);mkdirSync(parent,{recursive:true});const tmp=mkdtempSync(join(parent,'.lattice-import-'));
  try{
    for(const f of p.files){const path=join(tmp,f.path);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,f.text,{flag:'wx'});}
    writeFileSync(join(tmp,'component.json'),json(p.manifest),{flag:'wx'});
    requireThat(!existsSync(out),'Destination appeared during extraction');renameSync(tmp,out);
  }catch(e){rmSync(tmp,{recursive:true,force:true});throw e;}
  return out;
}
