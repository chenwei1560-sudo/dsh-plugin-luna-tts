// Anonymous, user-requested catalog lookup. Never send search terms, text or keys.
const endpoint = 'https://api.vuilabs.cn/api/tts/v1/voice/config?model_id=luna-tts-1.5'
const origin = 'https://lunalab-res.oss-cn-hangzhou.aliyuncs.com'
const clean = s => String(s ?? '').replace(/[^\p{L}\p{N} ·/-]/gu,'').slice(0,28)

export async function browse({language, search='', page=1}, signal) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100) return '页码从 1 开始。'
  const response = await fetch(endpoint, {
    redirect:'error', credentials:'omit',
    signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])
  })
  if (!response.ok) throw new Error('Voice catalog unavailable')
  const data = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 2*1024*1024) throw new Error('Catalog too large')
    data.push(chunk)
  }
  const {data:catalog} = JSON.parse(Buffer.concat(data).toString('utf8'))
  if (catalog?.resolvedModelId !== 'luna-tts-1.5') throw new Error('Unexpected model')
  const hits = new Map()
  for (const group of catalog.fullConfigs) for (const v of group.voices) {
    if (v.status !== 1 || !/^[a-zA-Z0-9_-]{1,96}$/.test(v.voiceId)) continue
    const lang = v.language?.split('-')[0]
    if (!['zh','en','ja','ko'].includes(lang) || (language && lang!==language)) continue
    const label = [clean(v.name),v.voiceId,lang,clean(group.scenario.name),clean(v.style)].filter(Boolean).join(' · ')
    if (!label.toLowerCase().includes(search.trim().toLowerCase())) continue
    if (!v.previewUrl) continue
    const url = new URL(v.previewUrl)
    if (url.origin!==origin || url.username || url.password || !/^\/ttsPreV1\/[\w./-]+\.(wav|mp3)$/i.test(url.pathname)) continue
    hits.set(v.voiceId, label+' · [试听]('+origin+url.pathname+')')
  }
  const start=(page-1)*8
  if (!hits.size || start>=hits.size) return '本页未找到可试听音色。请换一个关键词或从第一页开始。'
  return ['Luna-TTS · 共 '+hits.size+' 个匹配音色 · 第 '+page+' 页。以下为预录样音，不包含用户文案。',
    ...Array.from(hits.values()).slice(start,start+8)].join('\n')
}
