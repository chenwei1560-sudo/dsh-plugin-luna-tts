import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'
import { plan, splitText, parseWav, joinWav } from '../speech.js'

function fixture(rate=16000) {
  const b=Buffer.alloc(3244)
  b.write('RIFF'); b.writeUInt32LE(b.length-8,4); b.write('WAVEfmt ',8)
  b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22)
  b.writeUInt32LE(rate,24); b.writeUInt32LE(rate*2,28); b.writeUInt16LE(2,32)
  b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(3200,40)
  return b
}
const wav = () => new Response(fixture(),{headers:{'Content-Type':'audio/wav; charset=binary'}})
const sample = [{text:'早上好！',voice_id:'jingcheng',speed:0.9}]
async function harness(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'luna-test-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const tools={}, calls=[], prompts=[]
  const control=new AbortController()
  const exec={signal:control.signal,agent:{session:{header:{cwd:root}}},callId:'sample'}
  const policy={mode:'workspace-write',workspaceRoot:root}
  const ctx={
    tools:{register:tool=>{tools[tool.name]=tool}},
    approval:{request:async input=>{prompts.push(input); return 'allowed-once'}},
    credentials:{resolve:key=>{assert.equal(key,'VUILABS_API_KEY');return {value:'unit-test-only'}}},
    fs:{resolve:async path=>({path}),processPath:target=>target.path},
    sandboxPolicy:{resolve:()=>policy}
  }
  apply(ctx)
  t.mock.method(globalThis,'fetch',async(url,opts)=>{calls.push({url,opts});return wav()})
  return {root,tools,ctx,exec,control,calls,policy,prompts,
    run:(items=sample)=>tools.luna_tts.execute({items},exec)}
}
test('500 weighted units, rare Han, graphemes and expression tags',()=>{
  assert.deepEqual(splitText('a'.repeat(501)),['a'.repeat(500),'a'])
  for (const c of ['你','𠮷','カ','ー','한']) assert.equal(splitText(c.repeat(251)).length,2)
  assert.deepEqual(splitText('今天天气好。'+'a'.repeat(498)),['今天天气好。','a'.repeat(498)])
  assert.equal(splitText('a'.repeat(498)+'[laughs]笑')[1],'[laughs]笑')
  assert.equal(splitText('a'.repeat(499)+'👩‍💻')[1],'👩‍💻')
  assert.equal(plan([{text:'中𠮷\n英A'}]).costUnits,7)
})
test('input validation before synthesis',()=>{
  for (const items of [[],Array(21).fill(sample[0]),[{text:' '}],[{text:'a',speed:0.59}],
    [{text:'a',language:'de'}],[{text:'a',voice_id:'../foo'}],[{text:'汉'.repeat(8300)}]]) {
    assert.throws(()=>plan(items))
  }
})
test('checks PCM headers, truncated payload, matching sample rates and duration',()=>{
  const part=parseWav(fixture())
  assert.equal(parseWav(joinWav([part,part])).seconds,0.2)
  assert.throws(()=>parseWav(fixture().subarray(0,100)))
  assert.throws(()=>parseWav(Buffer.from('error')))
  assert.throws(()=>joinWav([part,parseWav(fixture(24000))]))
})
test('plan is local, no credentials and no paid network request',async t=>{
  const h=await harness(t)
  h.ctx.credentials.resolve=()=>{throw new Error('unexpected credentials access')}
  const res=await h.tools.luna_tts_plan.execute({items:[...sample,{text:'one',language:'en'}]},h.exec)
  assert.match(res,/2 次合成/);assert.match(res,/daisy/)
  assert.equal(h.calls.length,0);assert.equal(h.prompts.length,0)
})
test('no credential, rejected approval and read-only mode block synthesis',async t=>{
  const h=await harness(t)
  const original=h.ctx.credentials.resolve
  h.ctx.credentials.resolve=()=>undefined
  assert.match(await h.run(),/VUILABS_API_KEY/)
  h.ctx.credentials.resolve=original
  h.policy.mode='read-only'
  assert.match(await h.run(),/允许写入/)
  h.policy.mode='workspace-write';h.ctx.approval.request=async()=> 'rejected'
  assert.match(await h.run(),/未获得/)
  assert.equal(h.calls.length,0);assert.deepEqual(await readdir(h.root),[])
})
test('separate ordered tracks, one approval, merged speech, fixed host',async t=>{
  const h=await harness(t)
  const res=await h.run([...sample,{text:'A'.repeat(501),language:'en'},{text:'こんにちは',language:'ja'},{text:'안녕',language:'ko'}])
  assert.match(res,/已保存 4 条/);assert.equal(h.prompts.length,1)
  assert.equal(h.calls.length,5)
  const files=(await readdir(h.root)).sort()
  assert.equal(files.length,4)
  assert.match(files[0],/-01\.wav$/)
  assert.equal(parseWav(await readFile(join(h.root,files[1]))).seconds,0.2)
  assert.deepEqual(h.calls.map(c=>JSON.parse(c.opts.body).voice_id),['jingcheng','daisy','daisy','kanade','ji-hoon'])
  for(const {url,opts} of h.calls){
    assert.equal(url,'https://api.vuilabs.cn/v1/text-to-speech')
    assert.equal(opts.redirect,'error');assert.equal(opts.headers['X-API-Key'],'unit-test-only')
    assert.ok(JSON.parse(opts.body).text);assert.doesNotMatch(opts.body,/unit-test-only/)
  }
  assert.doesNotMatch(res,/unit-test-only/)
})
test('failed third request preserves completed and partial WAV without retry or error leakage',async t=>{
  const h=await harness(t)
  let calls=0
  globalThis.fetch.mock.mockImplementation(async()=>++calls===3 ? new Response('unit-test-only',{status:429}) : wav())
  const res=await h.run([...sample,{text:'心'.repeat(280)},...sample])
  assert.match(res,/部分完成 1\/2/);assert.match(res,/请求过于频繁/);assert.doesNotMatch(res,/unit-test-only/)
  assert.equal(calls,3);assert.equal((await readdir(h.root)).length,2)
})
test('0.3 binary writer gets guarded creation, policy and cancellation signal',async t=>{
  const h=await harness(t)
  let wrote=false
  h.ctx.fs.writeBytes=async (target,data,intent,signal,policy)=>{
    assert.equal(signal,h.exec.signal);assert.equal(policy,h.policy)
    assert.ok(target.path.startsWith(join(h.root,'Luna-')))
    assert.equal(intent.kind,'createIfAbsent');parseWav(data);wrote=true
  }
  await h.run();assert.ok(wrote)
})
test('errors, redirects, cancellation and invalid audio do not produce bogus files',async t=>{
  const h=await harness(t)
  for (const status of [200,302,401,500]){
    globalThis.fetch.mock.mockImplementation(async()=>new Response('unit-test-only',{status}))
    const res=await h.run()
    assert.match(res,/中止/);assert.doesNotMatch(res,/unit-test-only/)
  }
  globalThis.fetch.mock.mockImplementation(async()=>{throw new Error('unit-test-only')})
  assert.doesNotMatch(await h.run(),/unit-test-only/)
  h.control.abort()
  await assert.rejects(h.run(),{name:'AbortError'})
  assert.deepEqual(await readdir(h.root),[])
})
test('0.2 refuses symlink roots and changed workspaces',async t=>{
  const h=await harness(t)
  const link=join(h.root,'alias')
  await symlink(h.root,link,'dir')
  h.policy.workspaceRoot=link;h.exec.agent.session.header.cwd=link
  assert.match(await h.run(),/非链接/);assert.equal(h.calls.length,0)
  h.policy.workspaceRoot=h.root;h.exec.agent.session.header.cwd=h.root
  globalThis.fetch.mock.mockImplementation(async()=>{h.policy.workspaceRoot=link;return wav()})
  assert.match(await h.run(),/工作区已改变/)
  assert.deepEqual(await readdir(h.root),['alias'])
})
test('voice discovery is anonymous, filters locally and excludes untrusted links',async t=>{
  const h=await harness(t)
  h.ctx.credentials.resolve=()=>{ throw new Error('no credentials allowed') }
  let request
  globalThis.fetch.mock.mockImplementation(async(url,opts)=>{
    request={url,opts}
    const voice={status:1,name:'景澄',language:'zh-CN',voiceId:'jingcheng',style:'温和稳重',
      previewUrl:'https://lunalab-res.oss-cn-hangzhou.aliyuncs.com/ttsPreV1/example.wav'}
    return Response.json({data:{resolvedModelId:'luna-tts-1.5',fullConfigs:[{
      scenario:{name:'播客'},voices:[voice,{...voice,voiceId:'bad',previewUrl:'https://example.org/ttsPreV1/example.wav'}]
    }]}})
  })
  const result=await h.tools.luna_tts_voices.execute({search:'播客',language:'zh'},h.exec)
  assert.match(result,/jingcheng/);assert.doesNotMatch(result,/example.org/)
  assert.equal(request.url,'https://api.vuilabs.cn/api/tts/v1/voice/config?model_id=luna-tts-1.5')
  assert.equal(request.opts.credentials,'omit');assert.equal(request.opts.headers,undefined)
  assert.equal(request.opts.body,undefined);assert.equal(request.opts.redirect,'error')
})
