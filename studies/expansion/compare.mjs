import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const [name, directory] = process.argv.slice(2);
const here = import.meta.dirname;
const { manager, args } = JSON.parse(readFileSync(join(here, 'projects.json'), 'utf8'))[name];
const cli = resolve(here, '../../packages/cli/dist/cli.js');
const cwd = resolve(directory);
function run(command, params) {
  const child = spawnSync(command, params, { cwd, stdio: 'inherit' });
  if (child.status !== 0) throw child.error ?? new Error(command + ' failed');
}
if (name !== 'three.js') {
  if (manager === 'npm') run('npm',['ci','--ignore-scripts','--no-audit','--no-fund']);
  else if (manager.startsWith('yarn')) run('node',['.yarn/releases/yarn-4.12.0.cjs','install','--immutable','--mode=skip-build']);
  else run('npx',['--yes',manager,'install','--frozen-lockfile','--ignore-scripts']);
}
mkdirSync('study-results', {recursive:true});
function verify(label) {
  const result = spawnSync(process.execPath,[cli,'check','--json',...args],{cwd, encoding:'utf8',maxBuffer:50*1024*1024});
  if(result.stderr) console.error(result.stderr);
  if(!result.stdout) throw result.error ?? new Error('Empty report');
  writeFileSync('study-results/'+label+'.json',result.stdout);
  const report=JSON.parse(result.stdout);
  console.log(label,report.verified.length,'verified,',report.diagnostics.length,'diagnostics');
  for(const d of report.diagnostics) console.log(d.file,d.line,d.message);
  return report;
}
const baseline=verify('baseline');
for(const label of ['expanded','candidates']) {
  const path=join(here,name,label+'.patch');
  if(!existsSync(path)) continue;
  run('patch',['--batch','-p1','-i',path]);
  const report=verify(label);
  console.log('Added',report.verified.filter(x=>!baseline.verified.includes(x)));
  console.log('Lost',baseline.verified.filter(x=>!report.verified.includes(x)));
  if(report.diagnostics.length>baseline.diagnostics.length || report.verified.length<baseline.verified.length)process.exitCode=1;
}
