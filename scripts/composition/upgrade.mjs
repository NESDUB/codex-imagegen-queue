// Local, explicit migration from supplied Lattice baseline. Dry-run by default.
// No GitHub calls, no commits, no project concept/frontier/axioms reset.
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, lstatSync, renameSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { hash, json, readWithin, requireThat } from './protocol.mjs';
const template=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const baselineCLI='821ed1783939c58f409994726d9f911b39beb62bc02c45f3b20fa90fe8eaa742';
const baselineSkill='75a77feb34fda701ad83a525e0127d5367665c10cad64b4898f2b3334dd54d4d';
const files=['scripts/composition/protocol.mjs','scripts/composition/interchange.mjs','scripts/composition/workflow.mjs','scripts/composition/cli.mjs','scripts/composition/upgrade.mjs','lattice/protocols/composability.md','lattice/protocols/delegation.md','skills/lattice-delegate-html/SKILL.md','skills/lattice-component-import/SKILL.md'];
function noSymlinks(root,rel){let p=root;for(const part of rel.split('/')){p=join(p,part);if(existsSync(p)||(()=>{try{lstatSync(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}})()) requireThat(!lstatSync(p).isSymbolicLink(),'Symlink conflict: '+rel);}}
export function planUpgrade(root){
  requireThat(root!==template,'Upgrade target must be a separate project');
  requireThat(!existsSync(join(root,'handoff.json'))&&!existsSync(join(root,'lattice/handoff.json')),'Active handoff: reconcile before upgrading governance');
  for(const f of ['lattice/axioms.json','lattice/map.json','lattice/frontier.json','lattice/decisions.json','lattice/active-rules.json','AGENTS.md','scripts/lattice.ts'])readWithin(root,f);
  const changes=new Map();
  const put=(path,bytes)=>{noSymlinks(root,path);const prev=existsSync(join(root,path))?readFileSync(join(root,path)):null;const data=Buffer.from(bytes);if(!prev?.equals(data))changes.set(path,{before:prev,after:data});};
  const fresh=path=>{const desired=readWithin(template,path);noSymlinks(root,path);if(existsSync(join(root,path)))requireThat(readWithin(root,path).equals(desired),'Modified existing file requires manual reconciliation: '+path);put(path,desired);};
  for(const path of files)fresh(path);
  if(!existsSync(join(root,'lattice/components.json')))fresh('lattice/components.json');
  const script=readWithin(root,'scripts/lattice.ts');const newScript=readWithin(template,'scripts/lattice.ts');
  requireThat(hash(script)===baselineCLI||script.equals(newScript),'Modified Lattice CLI: reconcile rather than overwrite');put('scripts/lattice.ts',newScript);
  const skillPath='skills/lattice/SKILL.md', newSkill=readWithin(template,skillPath);
  if(existsSync(join(root,skillPath))){const s=readWithin(root,skillPath);requireThat(hash(s)===baselineSkill||s.equals(newSkill),'Modified Lattice skill: reconcile rather than overwrite');}put(skillPath,newSkill);
  const marker='<!-- LATTICE-COMPOSABILITY-V1 -->';const end='<!-- /LATTICE-COMPOSABILITY-V1 -->';
  const standard=readWithin(template,'AGENTS.md').toString();const block=standard.slice(standard.indexOf(marker),standard.indexOf(end)+end.length);
  let agents=readWithin(root,'AGENTS.md').toString();
  if(agents.includes(marker))requireThat(agents.includes(block),'Modified composability instructions: reconcile');
  else agents=agents.trimEnd()+'\n\n'+block+'\n';
  agents=agents.replace('`scripts/lattice.ts`, `.github/**`','`scripts/lattice.ts`, `scripts/composition/**`, `skills/lattice*/**`, `.github/**`');
  put('AGENTS.md',agents);
  const decisionPath='lattice/decisions.json', existing=JSON.parse(readWithin(root,decisionPath)), incoming=JSON.parse(readWithin(template,decisionPath)).decisions.filter(d=>d.id.startsWith('COMP-'));
  const oldIds=new Set(existing.decisions.map(d=>d.id));let added=false;
  for(const d of incoming){if(oldIds.has(d.id))requireThat(JSON.stringify(existing.decisions.find(x=>x.id===d.id))===JSON.stringify(d),'Decision collision '+d.id);else {existing.decisions.push(d);added=true;}}
  if(added)put(decisionPath,json(existing));
  // Compile with the same existing Lattice decision compiler, in a staging area.
  const stage=mkdtempSync(join(tmpdir(),'lattice-upgrade-'));
  try{
    for(const path of ['scripts/lattice.ts',...files.filter(p=>p.startsWith('scripts/')),decisionPath]){
      const data=changes.get(path)?.after??readWithin(root,path);mkdirSync(dirname(join(stage,path)),{recursive:true});writeFileSync(join(stage,path),data);
    }
    const args=process.versions.bun?[]:['--experimental-strip-types'];
    const run=spawnSync(process.execPath,[...args,join(stage,'scripts/lattice.ts'),'compile'],{encoding:'utf8'});
    requireThat(run.status===0,'Cannot compile merged decisions: '+run.stderr+run.stdout);put('lattice/active-rules.json',readWithin(stage,'lattice/active-rules.json'));
  }finally{rmSync(stage,{recursive:true,force:true});}
  if(existsSync(join(root,'.github/CODEOWNERS'))){noSymlinks(root,'.github/CODEOWNERS');let c=readFileSync(join(root,'.github/CODEOWNERS'),'utf8');const owner=c.match(/^\/scripts\/lattice\.ts\s+([^\r\n#]+)/m)?.[1]?.trim();if(owner){for(const glob of ['/scripts/composition/','/skills/lattice*/'])if(!c.split('\n').some(l=>l.trimStart().startsWith(glob+' ')))c=c.trimEnd()+'\n'+glob+' '+owner+'\n';put('.github/CODEOWNERS',c);}}
  return changes;
}
export function applyUpgrade(root,changes){
  for(const [path,c] of changes){noSymlinks(root,path);const live=existsSync(join(root,path))?readFileSync(join(root,path)):null;requireThat(c.before?live?.equals(c.before):live===null,'Concurrent change: '+path);}
  const applied=[];
  const replace=(path,bytes)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});const tmp=mkdtempSync(join(dirname(target),'.lattice-upgrade-'));try{const staged=join(tmp,'file');writeFileSync(staged,bytes);renameSync(staged,target);}finally{rmSync(tmp,{recursive:true,force:true});}};
  try{for(const [path,c] of changes){replace(path,c.after);applied.push(path);}}
  catch(e){for(const path of applied.reverse()){const c=changes.get(path);if(c.before)replace(path,c.before);else rmSync(join(root,path),{force:true});}throw e;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const args=process.argv.slice(2);requireThat(args[0]&&args.filter(a=>a!=='--apply').length===1,'Usage: node upgrade.mjs <existing-project> [--apply]');const root=resolve(args[0]);const changes=planUpgrade(root);if(args.includes('--apply'))applyUpgrade(root,changes);console.log(json({status:args.includes('--apply')?'UPGRADED':'DRY_RUN',changed:[...changes].map(([path,c])=>({path,before:c.before?hash(c.before):null,after:hash(c.after)})),preserved:['lattice/axioms.json','lattice/map.json','lattice/frontier.json','existing decisions','project source and tests'],committed:false}));}catch(e){console.error(json({status:'UPGRADE_CONFLICT',message:e.message}));process.exitCode=1;}
}
