import {readFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const name = process.env.NAME;
const [pkg, script] = JSON.parse(readFileSync('tooling/tests.json'))[name];
const manifest=JSON.parse(readFileSync('target/package.json'));
if(script!==manifest.scripts.test)throw Error('unexpected script');
const run=(command,args,cwd='target',env={})=>{
 const child=spawnSync(command,args,{cwd,env:{...process.env,...env},stdio:'inherit'});
 if(child.status!==0)process.exit(child.status||1);
};
if(process.env.STAGE==='candidate')run('patch',['--force','--fuzz=0','-p1','-i','../tooling/diffs/'+name+'.diff']);
const manager=pkg.split('@')[0];
if(manager==='pnpm')run('npx',['--yes',pkg,'--dir','target','install','--ignore-scripts','--frozen-lockfile'],'.');
else if(/^yarn@[34]/.test(pkg))run('npx',['--yes','--package','@yarnpkg/cli-dist@'+pkg.slice(5),'yarn','install','--immutable','--mode=skip-build'],'target',{YARN_ENABLE_SCRIPTS:'false'});
else if(manager==='npm')run('npm',[existsSync('target/package-lock.json')?'ci':'install','--ignore-scripts','--no-audit','--no-fund']);
else run('npx',['--yes',pkg,'install','--ignore-scripts','--frozen-lockfile']);
console.log('Starting repository tests');
run('npm',['test']);
