// Lattice composability: data-only contracts, exact dependency resolution.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, lstatSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, join, sep } from 'node:path';
export const hash = data => createHash('sha256').update(data).digest('hex');
export const json = data => JSON.stringify(data, null, 2) + '\n';
export const fail = message => { throw new Error(message); };
export const requireThat = (ok, message) => { if (!ok) fail(message); };
export const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
const idRE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const versionRE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const contractRE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*@[1-9]\d*$/;
export const validContract = x => typeof x === 'string' && contractRE.test(x);
export function safePath(path) {
  requireThat(typeof path === 'string' && path.length <= 240 && path.split('/').every(p => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(p) && !p.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)), `Unsafe relative path: ${path}`);
  return path;
}
export function readWithin(root, path) {
  safePath(path);
  const base = realpathSync(root), target = resolve(base, path);
  let current = base;
  for (const part of path.split('/')) {
    current = join(current, part);
    requireThat(!lstatSync(current).isSymbolicLink(), `Symlink forbidden: ${path}`);
  }
  requireThat(realpathSync(target).startsWith(base + sep) && lstatSync(target).isFile(), `Not a project file: ${path}`);
  return readFileSync(target);
}
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function unique(values, name) { requireThat(new Set(values).size === values.length, `Duplicate ${name}`); }
export function validateManifest(m) {
  requireThat(object(m) && m.schema_version === 1, 'Expected component manifest schema_version 1');
  requireThat(idRE.test(m.id ?? '') && versionRE.test(m.version ?? ''), 'Invalid component identity/version');
  requireThat(validContract(m.provides), 'Invalid provided contract');
  requireThat(Array.isArray(m.requires) && m.requires.every(validContract), 'requires must list exact contract major identities');
  unique(m.requires, 'dependency');
  requireThat(!m.requires.includes(m.provides), 'Component cannot require its own contract');
  requireThat(['logic','renderer','theme','adapter','application','harness'].includes(m.kind), 'Invalid component kind');
  requireThat(['experimental','adopted','deprecated'].includes(m.lifecycle), 'Invalid lifecycle');
  requireThat(Array.isArray(m.targets) && m.targets.length > 0 && m.targets.every(x=>['web','native','wasm','headless'].includes(x)), 'Invalid targets');
  unique(m.targets, 'target');
  requireThat(Array.isArray(m.files) && m.files.length > 0 && m.files.length <= 128, 'Invalid files list');
  m.files.forEach(safePath); unique(m.files.map(x=>x.toLowerCase()), 'file (case-insensitive)');
  requireThat(!m.files.some(x=>x.toLowerCase()==='component.json'), 'component.json is reserved');
  for (const p of m.files) requireThat(!m.files.some(q=>q!==p && q.toLowerCase().startsWith(p.toLowerCase()+'/')), 'File/directory collision');
  requireThat(m.files.includes(m.entry), 'Entry must be declared in files');
  requireThat(typeof m.provenance === 'string' && m.provenance.trim(), 'Provenance required');
  return m;
}
export const refOf = m => `${m.id}@${m.version}`;
export function loadRegistry(root) {
  const r = JSON.parse(readWithin(root,'lattice/components.json'));
  requireThat(r.schema_version===1 && object(r.contracts) && Array.isArray(r.components) && object(r.active), 'Invalid component registry');
  const contracts = new Map(), components = new Map();
  for (const [id,path] of Object.entries(r.contracts)) {
    requireThat(validContract(id), `Invalid contract ${id}`);
    const bytes=readWithin(root,path); contracts.set(id,{id,path,text:bytes.toString('utf8'),sha256:hash(bytes)});
  }
  unique(r.components,'manifest path');
  for (const path of r.components) {
    const bytes=readWithin(root,path), m=validateManifest(JSON.parse(bytes)); const ref=refOf(m);
    requireThat(!components.has(ref), `Duplicate component ${ref}`);
    for (const c of [m.provides,...m.requires]) requireThat(contracts.has(c), `Unknown contract ${c} in ${ref}`);
    const folder=dirname(path); const files=m.files.map(p=>{const path=folder==='.'?p:`${folder}/${p}`; const bytes=readWithin(root,path); return {path:p,bytes,sha256:hash(bytes)};});
    components.set(ref,{manifest:m,path,ref,sha256:hash(bytes),files});
  }
  for (const [c,ref] of Object.entries(r.active)) {
    const p=components.get(ref); requireThat(p?.manifest.provides===c && p.manifest.lifecycle==='adopted', `Invalid authoritative provider ${c}: ${ref}`);
  }
  return {contracts,components,active:r.active};
}
export function resolveGraph(reg, roots, selections={}, target='web', allowExperimental=false) {
  requireThat(Array.isArray(roots) && roots.length && roots.every(validContract),'At least one valid root contract required');
  requireThat(object(selections),'selections must be an object');
  const order=[], visiting=new Set(), visited=new Set();
  function visit(c) {
    requireThat(reg.contracts.has(c),`Unknown contract ${c}`);
    requireThat(!visiting.has(c),`Dependency cycle at ${c}`);
    if(visited.has(c))return;
    const ref=Object.hasOwn(selections,c)?selections[c]:reg.active[c];
    const p=reg.components.get(ref);
    requireThat(p?.manifest.provides===c,`Missing compatible provider for ${c}: ${ref??'(none)'}`);
    requireThat(p.manifest.lifecycle==='adopted'||(allowExperimental && p.manifest.lifecycle==='experimental'),`Provider not adopted: ${ref}`);
    requireThat(p.manifest.targets.includes(target),`${ref} does not support ${target}`);
    visiting.add(c); p.manifest.requires.forEach(visit); visiting.delete(c); visited.add(c);order.push(p);
  }
  roots.forEach(visit);
  for(const c of Object.keys(selections)) requireThat(visited.has(c),`Unused provider selection ${c}`);
  return order;
}
export function graphLock(reg,graph,target) {
  const ids=[...new Set(graph.flatMap(p=>[p.manifest.provides,...p.manifest.requires]))].sort();
  return {schema_version:1,target,contracts:ids.map(id=>({id,sha256:reg.contracts.get(id).sha256})),components:graph.map(p=>({ref:p.ref,provides:p.manifest.provides,manifest_sha256:p.sha256,files:p.files.map(f=>({path:f.path,sha256:f.sha256}))}))};
}
export function describeComponent(p) { return {ref:p.ref,path:p.path,provides:p.manifest.provides,requires:p.manifest.requires,kind:p.manifest.kind,lifecycle:p.manifest.lifecycle,targets:p.manifest.targets}; }
