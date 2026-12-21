export {}

const net = require('net')

function providerFetch(input: string, init: RequestInit) {
  if (process.versions.electron) return require('electron').net.fetch(input, init)
  return fetch(input, init)
}

function networkErrorMessage(error: any) {
  const cause = error?.cause
  const detail = cause?.code || cause?.message
  return detail ? `${error?.message || '请求失败'} (${detail})` : error?.message || '请求失败'
}

function isPrivateAddress(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === 'metadata.google.internal') return true
  const kind = net.isIP(host)
  if (kind === 6) {
    const groups = expandIPv6(host)
    if (!groups) return true
    if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
      const first = groups[6]
      const second = groups[7]
      return isPrivateAddress(`${first >> 8}.${first & 255}.${second >> 8}.${second & 255}`)
    }
    if (groups.slice(0, 6).every((group) => group === 0)) return true
    return (groups[0] & 0xfe00) === 0xfc00 ||
      (groups[0] & 0xffc0) === 0xfe80 ||
      (groups[0] & 0xff00) === 0xff00
  }
  if (kind !== 4) return false
  const parts = host.split('.').map(Number)
  return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 || (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168)
}

function expandIPv6(host: string) {
  const halves = host.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const explicit = [...left, ...right]
  if (explicit.some((group) => !/^[\da-f]{1,4}$/i.test(group))) return null
  const missing = 8 - explicit.length
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null
  return [...left.map((group) => parseInt(group, 16)), ...Array(missing).fill(0), ...right.map((group) => parseInt(group, 16))]
}

function validateRemoteUrl(value: string) {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || isPrivateAddress(parsed.hostname)) return null
    return parsed
  } catch { return null }
}

async function fetchModels(baseUrl: string, apiKey: string, protocol: string) {
  const remote = validateRemoteUrl(baseUrl)
  if (!remote) return { error: 'Provider URL 必须是 HTTPS 公网地址' }
  const suffix = protocol === 'openai' ? '/models' : '/v1/models'
  const url = remote.toString().replace(/\/+$/, '') + suffix
  try {
    const response = await providerFetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) return { error: `HTTP ${response.status}: ${response.statusText}` }
    const data = await response.json()
    const models = (data.data || data.models || []).map((item: any) => item.id || item.name).filter(Boolean)
    return { models }
  } catch (error: any) {
    return { error: networkErrorMessage(error) }
  }
}

async function generateImage(provider: any, model: string, prompt: string, options: any, format: string) {
  const remote = validateRemoteUrl(provider.base_url || '')
  if (!remote) return { error: 'Provider URL 必须是 HTTPS 公网地址' }
  const url = remote.toString().replace(/\/+$/, '') + '/images/generations'
  const body: Record<string, any> = {
    model, prompt, size: options?.size || '1024x1024',
    ...(format === 'openai' ? { n: 1, response_format: 'b64_json' } : { return_base64: true, extra_body: { response_format: 'b64_json' } }),
  }
  if (options?.style) body.style = options.style
  const response = await providerFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${provider.api_key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(120000),
  })
  const data = await response.json()
  if (!response.ok) return { error: data?.error?.message || `HTTP ${response.status}: ${response.statusText}` }
  const item = data?.data?.[0]
  if (item?.b64_json) return { image: `data:image/png;base64,${item.b64_json}` }
  if (!item?.url) return { error: 'API 未返回图片数据' }
  const imageUrl = validateRemoteUrl(item.url)
  if (!imageUrl) return { error: 'Provider 返回了不安全的图片地址' }
  const imageResponse = await fetch(imageUrl, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!imageResponse.ok) return { error: `下载图片失败: HTTP ${imageResponse.status}` }
  const contentType = imageResponse.headers.get('content-type') || 'image/png'
  const base64 = Buffer.from(await imageResponse.arrayBuffer()).toString('base64')
  return { image: `data:${contentType};base64,${base64}` }
}

export { validateRemoteUrl, fetchModels, generateImage, isPrivateAddress }
module.exports = { validateRemoteUrl, fetchModels, generateImage, isPrivateAddress }
