import { readWithin, requireThat, validContract, loadRegistry, resolveGraph, graphLock, hash, json, describeComponent, validateManifest } from './protocol.mjs';
import { readFileSync } from 'node:fs';
export function buildPlan(root,recipe) {
  requireThat(recipe?.schema_version===1&&['web','native','wasm','headless'].includes(recipe.target),'Invalid recipe');
  const reg=loadRegistry(root);
  const graph=resolveGraph(reg,recipe.roots,recipe.selections??{},recipe.target,recipe.experimental===true);
  const lock=graphLock(reg,graph,recipe.target);
  return {reg,graph,lock};
}
export function buildHTML(root,recipe) {
  requireThat(recipe.target==='web','Built-in compiler supports web only; native/WASM use a project build adapter with the plan');
  const {graph,lock}=buildPlan(root,recipe);
  const template=readWithin(root,recipe.template).toString('utf8');
  const imports={};
  for(const p of graph){
    const f=p.files.find(f=>f.path===p.manifest.entry);
    requireThat(/\.m?js$/.test(f.path),'Web adapter requires single-file ES module entry: '+p.ref);
    requireThat(Buffer.from(f.bytes.toString('utf8')).equals(f.bytes),'Entry is not UTF-8');
    imports['@lattice/'+p.manifest.provides]='data:text/javascript;base64,'+f.bytes.toString('base64');
  }
  const marker='<!-- LATTICE_IMPORT_MAP -->';
  requireThat(template.split(marker).length===2,'Host template must contain one LATTICE_IMPORT_MAP marker before module scripts');
  const data=json({imports}).replace(/</g,'\\u003c');
  const html=template.replace(marker,`<script type="importmap">\n${data}</script>`);
  return {html,lock:{...lock,template:recipe.template,template_sha256:hash(template),html_sha256:hash(html)}};
}
export function makeTask(root,request) {
  const reg=loadRegistry(root);
  const frontier=JSON.parse(readWithin(root,'lattice/frontier.json'));
  const rules=JSON.parse(readWithin(root,'lattice/active-rules.json'));
  const decisions=readWithin(root,'lattice/decisions.json');
  requireThat(rules.decisions_sha256===hash(decisions),'GOVERNANCE_DRIFT: compile active rules before delegation');
  requireThat(request.schema_version===1 && request.frontier===frontier.capability_id && typeof request.frontier==='string','Task must name the active frontier');
  requireThat(typeof request.objective==='string'&&request.objective.trim(),'Task objective required');
  requireThat(Array.isArray(request.acceptance)&&request.acceptance.length>0&&request.acceptance.every(x=>typeof x==='string'&&x.trim()),'Task acceptance criteria required');
  requireThat(['web','native','wasm','headless'].includes(request.target),'Invalid task target');
  const c=request.component;
  requireThat(c && Object.keys(c).every(k=>['id','version','provides','requires','kind'].includes(k)),'Task component must declare only its five identity/scope fields');
  validateManifest({...c,schema_version:1,files:['entry.js'],entry:'entry.js',targets:[request.target],lifecycle:'experimental',provenance:'delegated task'});
  const contract=reg.contracts.get(c.provides);requireThat(contract,'Define the active frontier contract before delegation: '+c.provides);
  const graph=c.requires.length?resolveGraph(reg,c.requires,{},request.target):[];
  const lock=graphLock(reg,graph,request.target);
  const relevant=[...new Set([c.provides,...lock.contracts.map(c=>c.id)])].map(id=>reg.contracts.get(id));
  const refs=request.references??[];
  requireThat(Array.isArray(refs)&&refs.length<=32,'Invalid references list');
  // Only owner-selected, relevant local files. Nothing is sent externally by this command.
  const referenceFiles=refs.map(path=>{const bytes=readWithin(root,path);requireThat(bytes.length<=65536&&Buffer.from(bytes.toString('utf8')).equals(bytes),'Reference must be small UTF-8 text: '+path);return {path,sha256:hash(bytes),text:bytes.toString('utf8')};});
  const total=relevant.reduce((n,x)=>n+x.text.length,0)+referenceFiles.reduce((n,x)=>n+x.text.length,0);
  requireThat(total<=180000,'Task packet too large; narrow the dependency contracts or references');
  const task={schema_version:1,frontier:request.frontier,objective:request.objective,component:c,target:request.target,acceptance:request.acceptance,dependency_lock:lock,contract_hashes:relevant.map(x=>({id:x.id,sha256:x.sha256})),reference_hashes:referenceFiles.map(x=>({path:x.path,sha256:x.sha256})),governance:{axioms_sha256:hash(readWithin(root,'lattice/axioms.json')),active_rules_sha256:hash(readWithin(root,'lattice/active-rules.json')),frontier_sha256:hash(readWithin(root,'lattice/frontier.json'))}};
  const prompt=[`# Lattice scoped contribution: ${c.id}`,`Objective: ${request.objective}`,`Active frontier: ${request.frontier}. Implement ONLY the assigned component.`,
    '## Contract and scope',json({component:c,target:request.target,acceptance:request.acceptance}),
    'Use the supplied direct dependency contracts. Transitive dependencies are host-owned; do not reimplement them or add undeclared imports. Existing logic remains authoritative. Do not modify host, registry, governance, or public contracts. If insufficient, return a specific contract-gap proposal, not a workaround. Experimental output only.',
    ...(c.kind==='renderer'?['Renderer: no microphone, audio clock, detection, trimming, persistence or independent production state. Consume host-supplied data and callbacks. Mount only in the given host; clean up listeners/timers on disposal.']:[]),
    ...(c.kind==='logic'?['Logic: no DOM or presentation dependency. Preserve inputs; honor units and errors. Return actual computed results and deterministic cases; do not invent results.']:[]),
    ...(c.kind==='theme'?['Theme: use existing token names and semantics; do not change behavior, data or event contracts.']:[]),
    '## Relevant contracts (direct and transitive; only direct imports permitted)',...relevant.map(x=>`### ${x.id}\n${x.text}`),
    '## Existing provider identities (do not copy implementations)',json(graph.map(describeComponent)),
    '## Applicable governance (compiled rules; scope determines applicability)',json(rules.active_rules.map(r=>({id:r.id,scope:r.scope,invariant:r.invariant}))),
    ...(referenceFiles.length?['## Explicitly selected examples / tokens / fixtures',...referenceFiles.map(x=>`### ${x.path}\n${x.text}`)]:[]),
    '## Return format', 'Return one JSON source package or a standalone HTML preview with an inert source capsule. Manifest schema_version: 1, id/version/provides/kind/requires exactly as assigned, targets: [target], lifecycle: experimental, provenance: truthful source description, entry: relative source file, files: exact relative source paths. Include each file as {"path":"...","text":"..."}. No generated dependency code inside source files. The preview shell is disposable; it may use explicitly labeled mock host inputs when no real host is available. Never represent simulated outputs as real engine results. The host will compose and test the extracted sources.',
    json({schema_version:1,manifest:{schema_version:1,...c,targets:[request.target],lifecycle:'experimental',provenance:'describe actual origin',entry:'entry.js',files:['entry.js']},files:[{path:'entry.js',text:'/* replace with actual source */'}]}),
    'For HTML use exactly <script type="application/json" id="lattice-source-v1"> followed by the JSON and </script>. Escape every literal < inside JSON as \\u003c. Do not fabricate SHA-256 hashes; the importer computes them. Source bytes must match the preview contribution. No secrets, external requests, undeclared dependencies or global side effects. Report actual tests and limitations.',
    '## Acceptance',...request.acceptance.map(a=>'- '+a), 'Output only relevant source, tests (within the declared files) and brief limitations. Keep new logic local; preserve the existing contracts.'
  ].join('\n\n')+'\n';
  return {task,prompt};
}
export function checkTaskFresh(root,task) {
  const reg=loadRegistry(root);
  const current=graphLock(reg,task.component.requires.length?resolveGraph(reg,task.component.requires,{},task.target):[],task.target);
  requireThat(JSON.stringify(current)===JSON.stringify(task.dependency_lock),'STALE_TASK: dependency graph changed');
  for(const c of task.contract_hashes)requireThat(reg.contracts.get(c.id)?.sha256===c.sha256,'STALE_TASK: contract changed: '+c.id);
  for(const r of task.reference_hashes)requireThat(hash(readWithin(root,r.path))===r.sha256,'STALE_TASK: reference changed: '+r.path);
  for(const [key,path] of [['axioms_sha256','lattice/axioms.json'],['active_rules_sha256','lattice/active-rules.json'],['frontier_sha256','lattice/frontier.json']])requireThat(hash(readWithin(root,path))===task.governance[key],'STALE_TASK: governance changed: '+path);
  requireThat(JSON.parse(readWithin(root,'lattice/active-rules.json')).decisions_sha256===hash(readWithin(root,'lattice/decisions.json')),'GOVERNANCE_DRIFT: decision compiler stale');
}
