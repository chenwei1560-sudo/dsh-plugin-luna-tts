// Pure planning, audio validation and the single outbound API request.
const double = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ]/u
const billDouble = /[\u4e00-\u9fff\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ]/u
const weight = c => /[\n\r]/.test(c) ? 0 : double.test(c) ? 2 : 1
const boundary = /[。！？.!?；;，,\n]/u
const LIMIT = 500
const MAX_BYTES = 24 * 1024 * 1024

export class Notice extends Error {}
export function splitText(text) {
  // Keep expression tags and grapheme clusters intact at chunk boundaries.
  const units = []
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  for (const part of text.split(/(\[[^\[\]\r\n]{1,128}\])/u)) {
    if (part.startsWith('[') && part.endsWith(']')) units.push(part)
    else for (const { segment } of segmenter.segment(part)) units.push(segment)
  }
  const result = []
  for (let start = 0; start < units.length;) {
    let end = start, sentence = start, length = 0
    while (end < units.length) {
      const size = Array.from(units[end]).reduce((v,c) => v + weight(c), 0)
      if (length + size > LIMIT) break
      length += size
      if (boundary.test(units[end])) sentence = end + 1
      end++
    }
    if (end === start) throw new Notice('单个字符组合超过接口上限，请精简。')
    if (end < units.length && sentence > start) end = sentence
    const chunk = units.slice(start,end).join('').trim()
    if (chunk) result.push(chunk)
    start = end
  }
  return result
}

export const voices = { zh:'qinyao', en:'daisy', ja:'kanade', ko:'ji-hoon' }
export function plan(items) {
  if (!Array.isArray(items) || !items.length || items.length > 20) throw new Notice('每批请提供 1 至 20 条配音文案。')
  let calls = 0, costUnits = 0
  const tracks = items.map((item, index) => {
    const {text, voice_id, speed = 1, language} = item ?? {}
    if (typeof text !== 'string' || !text.trim() || text.length > 16000 || !text.isWellFormed()) throw new Notice('第 ' + (index+1) + ' 条文案为空、过长或含无效字符。')
    if (language !== undefined && !Object.hasOwn(voices,language)) throw new Notice('语种可选 zh、en、ja 或 ko。')
    const voice = voice_id ?? voices[language ?? 'zh']
    if (typeof voice !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(voice)) throw new Notice('请使用 VUI Labs 音色 ID。')
    if (!Number.isFinite(speed) || speed < 0.6 || speed > 1.2) throw new Notice('语速范围为 0.6 到 1.2。')
    const chunks = splitText(text.trim())
    calls += chunks.length
    if (calls > 32) throw new Notice('本批超过 32 个合成片段，请分批生成。')
    for (const chunk of chunks) for (const c of chunk) costUnits += billDouble.test(c) ? 2 : 1
    return {voice, language, speed, chunks}
  })
  return {tracks, calls, costUnits}
}

export function parseWav(b) {
  const invalid = () => { throw new Notice('音频损坏、为空或不是支持的 PCM WAV。') }
  if (b.length < 44 || b.toString('ascii',0,4) !== 'RIFF' ||
      b.toString('ascii',8,12) !== 'WAVE' || b.readUInt32LE(4)+8 !== b.length) invalid()
  let fmt, data
  for (let i=12; i+8<=b.length;) {
    const id = b.toString('ascii',i,i+4), size = b.readUInt32LE(i+4)
    const end = i+8+size
    if (end > b.length) invalid()
    if (id==='fmt ') fmt = b.subarray(i+8,end)
    if (id==='data') data = b.subarray(i+8,end)
    i = end + (size % 2)
  }
  if (!fmt || fmt.length < 16 || !data?.length || fmt.readUInt16LE(0) !== 1) invalid()
  const channels = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4)
  const align = fmt.readUInt16LE(12), bits = fmt.readUInt16LE(14)
  if (![1,2].includes(channels) || ![8,16,24,32].includes(bits) ||
      rate < 8000 || rate > 192000 || align !== channels*bits/8 ||
      fmt.readUInt32LE(8) !== rate*align || data.length % align) invalid()
  return { fmt:fmt.subarray(0,16), data, seconds:data.length/(rate*align) }
}

export function joinWav(parts) {
  if (!parts.length || !parts.every(p=>p.fmt.equals(parts[0].fmt))) throw new Notice('分段音频格式不一致，无法合并。')
  const size = parts.reduce((sum,p)=>sum+p.data.length,0)
  const header = Buffer.alloc(44)
  header.write('RIFF'); header.writeUInt32LE(36+size+size%2,4)
  header.write('WAVEfmt ',8); header.writeUInt32LE(16,16)
  parts[0].fmt.copy(header,20)
  header.write('data',36); header.writeUInt32LE(size,40)
  return Buffer.concat([header,...parts.map(p=>p.data),Buffer.alloc(size%2)])
}

export async function synthesize(key, track, text, signal) {
  const response = await fetch('https://api.vuilabs.cn/v1/text-to-speech', {
    method:'POST', redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(90000)]),
    headers:{'Content-Type':'application/json','X-API-Key':key},
    body:JSON.stringify({model_id:'luna-tts-1.5', voice_id:track.voice,
      language:track.language, speed:track.speed, audio_format:'wav', text})
  })
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (response.status !== 200 || mime !== 'audio/wav') {
    await response.body?.cancel()
    const reasons = {401:'项目 Key 无效',402:'项目额度不足',403:'项目无权限',429:'请求过于频繁'}
    throw new Notice(reasons[response.status] ?? ('语音接口没有返回 WAV，请核对音色和项目状态（HTTP ' + response.status + '）。'))
  }
  const buffers = []
  let total = 0
  for await (const chunk of response.body) {
    total += chunk.byteLength
    if (total > MAX_BYTES) throw new Notice('单段音频超出大小限制。')
    buffers.push(chunk)
  }
  return parseWav(Buffer.concat(buffers))
}
