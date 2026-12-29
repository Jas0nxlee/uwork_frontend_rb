import assert from 'node:assert/strict'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync,existsSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
const archive=process.argv[2]
const version=JSON.parse(readFileSync(join(archive,'package.json'),'utf8')).version
assert.equal(version,'0.4.0-rc.1.20261229.4')
const load=name=>import(pathToFileURL(join(archive,'dsh','node_modules','@deepseek-ai',name,'lib','index.js')))
const {Context}=await load('cordis')
const ctx=new Context()
const until=async predicate=>{
  const started=Date.now()
  while(!predicate()){
    if(Date.now()-started>12000)throw Error('Condition was not reached')
    await wait(10)
  }
}
console.log('Loaded UWork Next',version,process.platform,process.arch)
try{
 const mount=async(name,options)=>ctx.plugin((await load('dsh-'+name)).default,options)
 for(const pkg of ['session-store','fs-local','subprocess-local','sandbox-local','session-data-persisted','session-projection'])await mount(pkg,{})
 await mount('sandbox-policy',{mode:'danger-full-access'})
 await mount('ptc-runtime-node',{})
 const runtime=ctx.ptcRuntime
 const spawn=ctx.subprocess.spawn.bind(ctx.subprocess)
 let control
 ctx.subprocess.spawn=spec=>{
   const handle=spawn(spec)
   if(handle.control)control=handle.control
   return handle
 }
 const owner={}
 const run=(program,options={})=>runtime.run(runtime.resolve({program,bindings:[],cwd:process.cwd(),stateOwner:owner,timeoutMs:16000,...options}))
 for(const queued of [false,true]){
  const file=queued?'delayed':'normal'
  const warmed=await run("var saved = 42; var fs = await import('node:fs'); saved")
  assert.equal(warmed.value,42,JSON.stringify(warmed.error))
  assert(control)
  const pipe=control
  const controller=new AbortController()
  let received=false
  const onFrame=chunk=>{if(chunk.toString().includes('before stop'))received=true}
  pipe.on('data',onFrame)
  pipe.pause()
  const pending=run('await Promise.resolve(); inspect("before stop"); fs.writeFileSync("'+file+'","ready"); while(true) {}',{signal:controller.signal})
  try{
    await until(()=>existsSync(file)&&pipe.readableLength>0)
    const bytes=pipe.readableLength
    pipe.resume()
    if(!queued)await until(()=>received)
    const deliveredBeforeAbort=received
    controller.abort()
    const result=await pending
    const output=result.output.filter(entry=>entry.type==='text').map(entry=>entry.text)
    console.log(JSON.stringify({file,bytes,deliveredBeforeAbort,output,reason:result.error?.kind,message:result.error?.message}))
    assert.equal(deliveredBeforeAbort,!queued)
    assert.equal(result.error?.kind,'abort')
    assert.match(result.error.message,/retained variables were cleared/)
    assert.deepEqual(output,queued?[]:['before stop\n'])
    assert.equal((await run('typeof saved')).value,'undefined')
  }finally{
    pipe.removeListener('data',onFrame)
    pipe.resume()
    controller.abort()
    await pending
  }
 }
 await runtime.release(owner)
 console.log('Both cancellations completed. The next execution used a fresh context.')
}finally{await ctx.fiber.dispose()}
