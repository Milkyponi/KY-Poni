// Isolated integration test against the real Rust server, never an existing Studio.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {setTimeout as sleep} from 'node:timers/promises'
import test from 'node:test'

test('Rust Studio, Browser Source, profiles and filters', {timeout:30000},async t=>{
 const dir=mkdtempSync(path.join(tmpdir(),'ky-server-'))
 const child=spawn(process.env.KY_SERVER||'target/debug/kyponi-server',[],{
  env:{...process.env,KY_PONI_CONFIG_HOME:dir,PORT:'0'},stdio:['ignore','pipe','inherit']
 })
 const events=[],sockets=[]
 t.after(async()=>{
  for(const ws of sockets) ws.terminate()
  if(child.exitCode===null){const end=once(child,'exit');child.kill();await end}
  rmSync(dir,{recursive:true,force:true})
 })
 const [line]=await once(createInterface({input:child.stdout}),'line')
 const origin=new URL(line.split(' ').at(-1)).origin
 const request=async(route,data,code=200)=>{
  const res=await fetch(origin+'/api/'+route,data&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const text=await res.text()
  assert.equal(res.status,code,route+' '+text.slice(0,140))
  return JSON.parse(text)
 }
 assert.equal((await request('version')).version,'2.0.0')
 assert.equal((await fetch(origin+'/api/config',{headers:{Origin:'https://untrusted.example'}})).status,403)
 for(const file of ['/','/overlay','/desktop.js','/dashboard.js','/themes/persona5/style.css']){
  assert.equal((await fetch(origin+file)).status,200,file)
 }
 assert.equal((await request('themes')).themes.length,3)
 assert.equal((await request('profiles')).active,'Utama')
 assert.equal((await request('profiles',{action:'create',name:'Game'})).active,'Game')
 const wait=async condition=>{for(let i=0;i<100;i++){if(condition())return;await sleep(20)}assert.fail('Timed out: '+condition)}
 async function overlay(name,preview){
  const socket=new WebSocket(origin.replace('http:','ws:')+'/ws')
  sockets.push(socket)
  socket.on('message',m=>events.push({name,...JSON.parse(m)}))
  await once(socket,'open')
  socket.send(JSON.stringify({type:'REGISTER_OVERLAY',audio:true,preview}))
  socket.ping();await once(socket,'pong')
  return socket
 }
 await overlay('preview',true)
 const first=await overlay('first',false)
 await overlay('second',false)
 assert.equal((await request('status')).overlayCount,2)
 await request('config',{filters:{blockedWords:['blockme']},theme:'classic'})
 await wait(()=>events.some(e=>e.type==='CONFIG_UPDATED'))
 const update=events.find(e=>e.type==='CONFIG_UPDATED')
 assert.equal(update.config.theme,'classic')
 for(const field of ['filters','profiles','target','targetConfirmed','channelProfile','themePreferences'])assert(!Object.hasOwn(update.config,field))
 await request('simulate',{message:'blockme'})
 await request('simulate',{message:'one'})
 await wait(()=>events.filter(e=>e.type==='CHAT_MESSAGE').length>=3)
 assert.equal((await request('live')).filtered,1)
 const probe={action:'audioTest',confirmed:true,role:'chat'}
 await request('live',probe)
 for(const [start,end] of [['pause','resume'],['mute','unmute'],['hide','show']]){
  await request('live',{action:start});await request('live',probe,409);await request('live',{action:end})
 }
 first.close();await once(first,'close')
 await request('simulate',{message:'two'})
 await wait(()=>events.some(e=>e.name==='second'&&e.audible))
 assert.deepEqual(events.filter(e=>e.type==='AUDIO_TEST').map(e=>e.name),['first'])
 assert.deepEqual(events.filter(e=>e.audible).map(e=>e.name),['first','second'])
 assert(!events.some(e=>'_generation' in e))
 await request('themes/install',{themeId:'../bad'},400)
 await request('updater/restart',{filePath:'/tmp/nope'},400)
 await request('connect',{target:'not valid!'},400)
})
