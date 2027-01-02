import {readdirSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {getHeapStatistics} from 'node:v8';
const strategy=process.argv[2], tagged=strategy.startsWith('tags');
const width=Number(strategy.split('-')[1]);
const all=readdirSync('src',{recursive:true}).filter(x=>x.endsWith('.js')).map(x=>'src/'+x).sort();
const files=tagged?all.filter(f=>/@(?:requires|ensures|decreases)\b/.test(readFileSync(f,'utf8'))):all;
const groups=tagged?[files.filter(f=>f.startsWith('src/math/')),files.filter(f=>!f.startsWith('src/math/'))]:[files];
const out={strategy,total:files.length,defaultLimit:getHeapStatistics().heap_size_limit,explicitLimit:spawnSync('node',['--max-heap-size=1024','-p','require("v8").getHeapStatistics().heap_size_limit'],{encoding:'utf8'}).stdout.trim(),reports:[]};
mkdirSync('stats');
console.log(out);
for(const group of width?[...groups]:[files])for(let i=0;i<group.length;i+=width||files.length){
 const batch=group.slice(i,i+(width||files.length));
 const id=out.reports.length;
 const start=Date.now();
 const q=spawnSync('/usr/bin/time',['-f','%M','-o','rss',process.execPath,'--max-heap-size=1024','node_modules/verifyscript/dist/cli.js','check','--json','--isolated','--float64','--no-config',...batch],{encoding:'utf8',maxBuffer:100*1024*1024,timeout:2400000});
 let r;try{r=JSON.parse(q.stdout)}catch{}
 let item={id,batch,secs:(Date.now()-start)/1000,rss:Number(readFileSync('rss','utf8').trim().split('\n').at(-1)),exit:q.status,complete:[0,1].includes(q.status)&&!!r?.verified&&r.complete!==false,proofs:r?.verified?.length,diagnostics:r?.diagnostics?.length};
 console.log(id,item.secs,item.rss,item.exit,item.proofs,item.diagnostics,batch[0]);
 if(!item.complete) console.log(q.stderr.slice(0,1200));
 writeFileSync('stats/'+id+'.json',q.stdout);
 out.reports.push(item);writeFileSync('stats/run.json',JSON.stringify(out));
}
