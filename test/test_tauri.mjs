// Isolated X display and session bus only. No OBS, YouTube or user profile.
import {fixture} from './obs_fixture.js'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {join} from 'node:path'
import {createServer} from 'node:net'
import test from 'node:test'
import assert from 'node:assert/strict'

test('Tauri desktop follows OBS Program and restores BRB controls',{timeout:50000},async t=>{
 const obs=await fixture(t,false)
 const dir=mkdtempSync(join(tmpdir(),'ky-desktop-'))
 const probe=createServer().listen(0,'127.0.0.1')
 await once(probe,'listening')
 const port=String(probe.address().port)
 probe.close()
 const origin='http://127.0.0.1:'+port
 const env={...process.env,KY_PONI_CONFIG_HOME:dir,PORT:port,XDG_CONFIG_HOME:dir+'/config',XDG_DATA_HOME:dir+'/data',XDG_CACHE_HOME:dir+'/cache'}
 writeFileSync(join(dir,'desktop.json'),JSON.stringify({name:'KY-Poni',settings:{
   host:obs.options.host,port:obs.options.port,autoConnect:true,reconnect:true,sceneSync:true,
   mappings:[{scene:'B',profile:'Game',hide:true,mute:true}],fallback:'Utama'
 }}))
 const child=spawn(process.env.KY_DESKTOP||'target/debug/ky-poni',[],{env,stdio:'inherit'})
 t.after(async()=>{
   if(child.exitCode===null){
    const done=once(child,'exit')
    try {await fetch(origin+'/api/shutdown',{method:'POST'})} catch {child.kill()}
    await Promise.race([done,wait(2000)])
    if(child.exitCode===null)child.kill()
   }
   rmSync(dir,{recursive:true,force:true,maxRetries:3})
 })
 const api=async(name,body)=>{
   const response=await fetch(origin+'/api/'+name,body&&{method:'POST',body:JSON.stringify(body)})
   assert(response.ok,await response.clone().text())
   return response.json()
 }
 async function until(fn){
  for(let i=0;i<160;i++){if(await fn())return;await wait(100)}
  assert.fail(String(fn))
 }
 await until(()=>obs.event)
 assert.equal((await api('status')).version,'2.0.0')
 await api('profiles',{action:'create',name:'Game'})
 await api('profiles',{action:'activate',name:'Utama'})
 obs.program='B'
 for(let i=0;i<100;i++)obs.event('CurrentProgramSceneChanged')
 await until(async()=> (await api('profiles')).active==='Game')
 const brb=await api('live')
 assert(brb.hidden&&brb.muted)
 const prev=obs.event
 obs.drop()
 await until(()=>prev!==obs.event)
 assert((await api('live')).hidden)
 obs.program='A';obs.event('CurrentProgramSceneChanged')
 await until(async()=> (await api('profiles')).active==='Utama')
 const restored=await api('live')
 assert(!restored.hidden&&!restored.muted)
 assert.deepEqual(obs.writes,[])
 await wait(Number(process.env.KY_SCREENSHOT_DELAY||500))
})
