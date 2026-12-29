import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync,writeFileSync,realpathSync} from 'node:fs'
const archive=process.argv[2]
const version=JSON.parse(readFileSync(join(archive,'package.json'),'utf8')).version
assert.equal(version,'0.4.0-rc.1.20261229.4')
const load=name=>import(pathToFileURL(join(archive,'dsh','node_modules','@deepseek-ai',name,'lib','index.js')))
const {Context}=await load('cordis')
const cwd=realpathSync(process.cwd())
const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd,encoding:'utf8'})
git('init','-q','-b','main')
writeFileSync('existing.txt','committed\n')
git('add','existing.txt')
git('-c','user.email=test@example.org','-c','user.name=Test','-c','commit.gpgsign=false','commit','-q','-m','start')
const before=git('rev-parse','HEAD')
writeFileSync('existing.txt','local edits\n')
const status=git('status','--porcelain')
console.log('Loaded UWork Next',version,process.platform,process.arch)
const ctx=new Context()
const events=[]
let seq=0
const session={id:'probe',header:{cwd},append(type,data){const e={seq:++seq,type,data};events.push(e);return e}}
const publish=(type,turn)=>ctx.emit('session/event',session,{type,data:{turn},seq:++seq})
const settle=()=>ctx.waterfall('tools/pre-execute',{agent:{session}},()=>Promise.resolve())
try{
 await ctx.plugin((await load('dsh-subprocess-local')).default)
 await ctx.plugin((await load('dsh-fs-local')).default)
 await ctx.plugin(await load('dsh-workspace-changes'),{})
 for(const turn of [1,2]){
  publish('turn/start',turn)
  await settle()
  writeFileSync('item'+turn+'.txt','change '+turn+'\n')
  publish('tool/result',turn)
  await ctx.serial('agent/turn-stopping',{agent:{session},turn,signal:new AbortController().signal})
  publish('turn/end',turn)
  await settle()
 }
 if(process.env.DELAY_ONCE==='1')console.log('Delayed Git operation',readFileSync('.git/slow-once/args','utf8').trim())
 const records=events.map(e=>[e.data.turn,ctx.workspaceChanges.summary(session.id,e.seq).files.map(f=>f.display)])
 console.log('Observed workspace summaries',JSON.stringify(records))
 assert.deepEqual(records,process.env.DELAY_ONCE==='1'?[[2,['item2.txt']]]:[[1,['item1.txt']],[2,['item2.txt']]])
 assert.equal(readFileSync('existing.txt','utf8'),'local edits\n')
 for(const turn of [1,2]) assert.equal(readFileSync('item'+turn+'.txt','utf8'),'change '+turn+'\n')
 assert.equal(git('rev-parse','HEAD'),before)
 assert.equal(git('diff','--cached','--name-only'),'')
 assert.equal(git('status','--porcelain'),status+'?? item1.txt\n?? item2.txt\n')
 console.log('Original local edits, both new files, HEAD and index preserved')
}finally{await ctx.fiber.dispose()}
