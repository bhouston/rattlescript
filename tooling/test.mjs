import {readFileSync,existsSync,renameSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
for (const path of ['package.json','pnpm-workspace.yaml','pnpm-lock.yaml','tsconfig.json','vitest.config.ts']) {
 if(existsSync(path))renameSync(path,path+'.parent');
}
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
if (manager === 'pnpm' || manager === 'bun' || manager === 'yarn') {
 const bin = pkg === 'pnpm' ? 'pnpm@12.16.1' : pkg === 'yarn' ? 'yarn@1.22.22' : pkg;
 if (/^yarn@[34]/.test(pkg))run('npx',['--yes','--package','@yarnpkg/cli-dist@'+pkg.slice(5),'yarn','test']);
 else run('npx',['--yes',bin,'test']);
} else run('npm',['test']);
