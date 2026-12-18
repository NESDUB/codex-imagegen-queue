import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry, describeComponent, readJSON, json, requireThat } from './protocol.mjs';
import { fromDirectory, pack, parseSubmission, inspectSubmission, extract } from './interchange.mjs';
import { buildPlan, buildHTML, makeTask, checkTaskFresh } from './workflow.mjs';
export function compositionCLI(root,args) {
  try {
    const [cmd,a,b,c]=args;
    const out=data=>console.log(typeof data==='string'?data:json(data));
    const write=(p,data)=>{mkdirSync(dirname(resolve(p)),{recursive:true});writeFileSync(p,data,{flag:'wx'});};
    if(cmd==='component') {
      const r=loadRegistry(root);
      if(a==='find'){const q=(b??'').toLowerCase();out([...r.components.values()].filter(p=>JSON.stringify(describeComponent(p)).toLowerCase().includes(q)).map(describeComponent));}
      else if(a==='show'){const p=r.components.get(b);requireThat(p,'Unknown component '+b);out({...describeComponent(p),contract:r.contracts.get(p.manifest.provides),files:p.files.map(f=>({path:f.path,sha256:f.sha256}))});}
      else throw Error('Usage: component find [query] | show <id@version>');
    } else if(cmd==='compose') {
      requireThat(a,'Usage: compose <recipe.json> [new-output.html | --plan]');const recipe=readJSON(a);
      if(!b||b==='--plan')out(buildPlan(root,recipe).lock);
      else {const {html,lock}=buildHTML(root,recipe);requireThat(!existsSync(b)&&!existsSync(b+'.lock.json'),'Output or lock already exists');write(b,html);write(b+'.lock.json',json(lock));out({status:'COMPILED',html:b,lock:b+'.lock.json'});}
    } else if(cmd==='delegate') {
      requireThat(a&&b,'Usage: delegate <request.json> <new-task-directory>');const {task,prompt}=makeTask(root,readJSON(a));mkdirSync(b,{recursive:false});write(join(b,'task.json'),json(task));write(join(b,'PROMPT.md'),prompt);out({status:'DELEGATION_READY',directory:b,external_transfer:false});
    } else if(cmd==='pack') {
      requireThat(a&&b&&c,'Usage: pack <experimental-component-directory> <preview.html> <new-output.html>');write(c,pack(fromDirectory(a),readFileSync(b,'utf8')));out({status:'PACKED',output:c});
    } else if(cmd==='inspect'||cmd==='extract') {
      requireThat(a&&(cmd==='inspect'||b),'Usage: inspect <submission> [task.json] | extract <submission> <new-directory> [task.json]');
      const taskPath=cmd==='inspect'?b:c;const task=taskPath?readJSON(taskPath):null;
      if(task)checkTaskFresh(root,task);
      const p=parseSubmission(readFileSync(a,'utf8'));const result=inspectSubmission(p,task);
      if(cmd==='extract')result.extracted=extract(p,b);
      out(result);
    } else {out('component find/show | compose | delegate | pack | inspect | extract');return 1;}
    return 0;
  }catch(e){console.error(json({status:'COMPOSITION_ERROR',message:String(e.message??e)}));return 1;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let args=process.argv.slice(2),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
  if(args[0]==='--project'){root=resolve(args[1]);args=args.slice(2);}
  process.exitCode=compositionCLI(root,args);
}
