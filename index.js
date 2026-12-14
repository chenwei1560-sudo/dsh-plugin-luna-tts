import { access, lstat, realpath, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { plan, joinWav, synthesize, Notice } from './speech.js'
import { browse } from './catalog.js'

export const name = 'luna-tts'
export const inject = ['tools', 'approval', 'sandboxPolicy', 'credentials', 'fs']

const setup = '请在 https://vuilabs.cn/ 注册或登录并创建项目 API Key。在 Harness 本地凭据中配置 VUILABS_API_KEY 后再试。不要把 Key 发到对话。配置方法见 https://github.com/chenwei1560-sudo/dsh-plugin-luna-tts#setup'
const parameters = {
  type:'object', additionalProperties:false, required:['items'],
  properties:{
    items:{type:'array', description:'一条对应一个 WAV，1 至 20 条。', items:{
      type:'object', additionalProperties:false, required:['text'], properties:{
        text:{type:'string',description:'用户确认朗读的原文，保留标点和语气标签。'},
        language:{type:'string',enum:['zh','en','ja','ko'],description:'中文、英语、日语、韩语。'},
        voice_id:{type:'string',description:'音色 ID。中文沁瑶 qinyao、景澄 jingcheng，英文 daisy，日文 kanade，韩文 ji-hoon。可用项目音色。'},
        speed:{type:'number',description:'0.6 至 1.2，默认 1。'}
      }
    }}
  }
}
const output = {schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]}

function summary(p) {
  return p.tracks.length+' 条配音，'+p.calls+' 次合成，预计 '+p.costUnits+' 个计费字符。'
}
function preview(p) {
  return '仅预估，未合成。'+summary(p)+'计费以项目账单为准。https://doc.vuilabs.cn/price/\n'+
    p.tracks.map((t,i)=>(i+1)+'. '+t.voice+' × '+t.speed+'，'+t.chunks.length+' 段').join('\n')
}
function getPolicy(ctx,session) {
  const p = ctx.sandboxPolicy.resolve({session})
  if (!['workspace-write','danger-full-access'].includes(p.mode) || !isAbsolute(p.workspaceRoot ?? '')) {
    throw new Notice('请选择允许写入的本地工作区，再生成配音。')
  }
  return p
}
async function writer(ctx,exec) {
  const session = exec.agent?.session
  if (!session) throw new Notice('请在本地 Harness 工作区会话中生成配音。')
  const root = getPolicy(ctx,session).workspaceRoot
  if (typeof ctx.fs.writeBytes !== 'function') {
    // Harness 0.2.x has no binary writer. Only accept a local physical root.
    if (typeof ctx.fs.processPath !== 'function' || !session.header?.cwd ||
        resolve(session.header.cwd) !== resolve(root) || (await lstat(root)).isSymbolicLink() ||
        (await realpath(root)) !== resolve(root)) throw new Notice('旧版 Harness 仅支持本地实际目录，请选择非链接的工作区。')
    const mapped = await ctx.fs.resolve(root,{signal:exec.signal})
    if (ctx.fs.processPath(mapped) !== root) throw new Notice('此版本不支持该工作区的文件映射。')
    await access(root,constants.W_OK)
  }
  const batch = randomUUID().slice(0,12)
  return async (index,parts,partial) => {
    exec.signal.throwIfAborted()
    const p = getPolicy(ctx,session)
    if (p.workspaceRoot !== root) throw new Notice('工作区已改变，停止写入。')
    const label = 'Luna-'+batch+'-'+String(index+1).padStart(2,'0')+(partial?'-partial':'')+'.wav'
    const path = join(root,label)
    const data = joinWav(parts)
    if (typeof ctx.fs.writeBytes === 'function') {
      const target = await ctx.fs.resolve(path,{signal:exec.signal})
      await ctx.fs.writeBytes(target,data,{kind:'createIfAbsent'},exec.signal,p)
    } else {
      if ((await realpath(root)) !== root) throw new Notice('工作区路径发生变化。')
      await writeFile(path,data,{flag:'wx',mode:0o600,signal:exec.signal})
    }
    return path
  }
}

async function generate(ctx, p, exec) {
  const hit = await ctx.credentials.resolve('VUILABS_API_KEY')
  if (!hit?.value?.trim()) return '未合成。'+setup
  const save = await writer(ctx,exec)
  const reason = 'Luna-TTS 将朗读文案发送到 api.vuilabs.cn，使用你的项目额度并在当前工作区新建 WAV。'+summary(p)+'超过赠送额度会扣费。是否继续？'
  const decision = await ctx.approval.request({agent:exec.agent,callId:exec.callId,
    toolName:'luna_tts',signal:exec.signal,reason})
  if (decision !== 'allowed-once') return '未获得本次配音授权。未发送文案，未合成。'
  const done = []
  for (const [i,t] of p.tracks.entries()) {
    const parts = []
    let total = 0
    const record = async partial => {
      const path = await save(i,parts,partial)
      const sec = parts.reduce((sum,b)=>sum+b.seconds,0).toFixed(2)
      done.push((i+1)+'. '+(partial?'部分完成 '+parts.length+'/'+t.chunks.length+' 段 ':'')+
        t.voice+' × '+t.speed+' · '+sec+' 秒 · '+path)
    }
    let writing = false
    try {
      for (const text of t.chunks) {
        exec.signal.throwIfAborted()
        const audio = await synthesize(hit.value.trim(),t,text,exec.signal)
        total += audio.data.length
        if (total > 96*1024*1024) throw new Notice('单条音频超过 96 MiB，请拆分任务。')
        if (parts.length && !parts[0].fmt.equals(audio.fmt)) throw new Notice('音频采样格式改变。')
        parts.push(audio)
      }
      writing = true
      await record(false)
    } catch (err) {
      exec.signal.throwIfAborted()
      let why = err instanceof Notice ? err.message : writing ? 'WAV 写入失败。' : '网络或音频响应异常。'
      if (!writing && parts.length) {
        try { await record(true) } catch { exec.signal.throwIfAborted(); why += '已合成的部分未能保存。' }
      }
      return ['第 '+(i+1)+' 条中止，后续条目未请求。'+why+'请先核对用量，不要自动重试。',...done].join('\n')
    }
  }
  return ['Luna-TTS 已保存 '+done.length+' 条 WAV。请逐条提供文件链接。',...done].join('\n')
}

export function apply(ctx) {
  ctx.tools.register({
    name:'luna_tts_voices',
    description:'免费查找 Luna-TTS 音色并返回可点击的官方试听链接。按需读取公开目录，筛选在本地完成。无需 Key，不合成用户文案。',
    parameters:{type:'object', additionalProperties:false, properties:{
      language:{type:'string',enum:['zh','en','ja','ko']},
      search:{type:'string',description:'可选一个关键词，例如 景澄、播客、温柔、Daisy 或音色 ID。'},
      page:{type:'integer',description:'从 1 开始，每页 8 个音色。'}
    }},
    output, timeoutMs:20000,
    presentCall:()=>({card:'generic',title:'Luna-TTS · 选音色与试听'}),
    async execute(args,exec) {
      try { return await browse(args,exec.signal) }
      catch {
        exec.signal.throwIfAborted()
        return '暂时无法读取公开试听目录。可在 https://vuilabs.cn/ 查看可用音色。'
      }
    }
  })
  for (const dry of [true,false]) {
    ctx.tools.register({
      name:dry?'luna_tts_plan':'luna_tts',
      description:dry ? '本地预估 Luna-TTS 配音的音色、分段和计费字符，不向语音服务发送内容，不生成文件。'
        : '用户要求配音、朗读或导出语音文件时，用 Luna-TTS 按顺序批量生成 WAV。长文自动合并，无需手动拆分。每次须授权。不要把密钥放进参数，勿自动重试。',
      parameters,output,timeoutMs:900000,
      presentCall:()=>({card:'generic',title:dry?'Luna-TTS · 预估配音用量':'Luna-TTS · 生成 WAV 配音'}),
      async execute(args,exec) {
        try {
          exec.signal.throwIfAborted()
          const p = plan(args.items)
          return dry ? preview(p) : await generate(ctx,p,exec)
        } catch (err) {
          exec.signal.throwIfAborted()
          return err instanceof Notice ? err.message : '无法开始合成，请检查本地工作区、项目凭据和会话审批设置。'
        }
      }
    })
  }
}
