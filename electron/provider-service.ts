export {}

const net = require('net')
const dns = require('dns').promises

function providerFetch(input: string, init: RequestInit) {
  if (process.versions.electron) return require('electron').net.fetch(input, init)
  return fetch(input, init)
}

function networkErrorMessage(error: any) {
  const cause = error?.cause
  const detail = cause?.code || cause?.message
  return detail ? `${error?.message || '请求失败'} (${detail})` : error?.message || '请求失败'
}

function normalizeHostname(hostname: string) {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function isPrivateAddress(hostname: string) {
  const host = normalizeHostname(hostname)
  if (host.includes('%')) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host.endsWith('.internal') || host === 'metadata.google.internal') return true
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
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && parts[2] === 100) ||
    (a === 203 && b === 0 && parts[2] === 113) ||
    a >= 224
}

/**
 * 判断主机是否属于用户可主动配置的本地/局域网 Provider 地址。
 * 仅用于 Provider base_url，不用于 Provider 返回值、更新下载等不可信 URL。
 */
function isLocalProviderHost(hostname: string) {
  const host = normalizeHostname(hostname)
  if (!host || host.includes('%')) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const kind = net.isIP(host)
  if (kind === 6) {
    const groups = expandIPv6(host)
    if (!groups) return false
    if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
      const first = groups[6]
      const second = groups[7]
      return isLocalProviderHost(`${first >> 8}.${first & 255}.${second >> 8}.${second & 255}`)
    }
    if (groups.slice(0, 7).every((group) => group === 0)) return groups[7] === 1
    return (groups[0] & 0xfe00) === 0xfc00
  }
  if (kind === 4) {
    const [a, b] = host.split('.').map(Number)
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  // Docker/局域网单标签主机名（如 http://ollama:11434/v1）
  return !host.includes('.')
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
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isPrivateAddress(parsed.hostname)) return null
    return parsed
  } catch { return null }
}

async function resolvePublicHost(hostname: string) {
  const host = normalizeHostname(hostname)
  if (isPrivateAddress(host)) return false
  if (net.isIP(host)) return true
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true })
    if (!records.length) return false
    return records.every((record: any) => !isPrivateAddress(record.address))
  } catch {
    // 解析失败时放行，让实际请求自行暴露网络错误；私有字面量地址已在上方拦截
    return true
  }
}

async function validateRemoteUrlResolved(value: string) {
  const parsed = validateRemoteUrl(value)
  if (!parsed) return null
  if (!(await resolvePublicHost(parsed.hostname))) return null
  return parsed
}

/**
 * 校验用户配置的 Provider base_url：
 * - 任何主机都可用 HTTPS（拒绝 metadata/多播等危险地址与 URL 内认证信息）；
 * - 仅本地/局域网 Provider 允许 HTTP，公网地址仍强制 HTTPS。
 */
function validateProviderUrl(value: string) {
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password) return null
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = normalizeHostname(parsed.hostname)
    if (!host || host.includes('%')) return null
    const local = isLocalProviderHost(host)
    if (!local && isPrivateAddress(host)) return null
    if (parsed.protocol === 'http:' && !local) return null
    return parsed
  } catch { return null }
}

function isLocalProviderUrl(value: string) {
  const parsed = validateProviderUrl(value)
  return !!parsed && isLocalProviderHost(parsed.hostname)
}

async function resolveProviderHost(hostname: string, requireLocal: boolean) {
  const host = normalizeHostname(hostname)
  if (net.isIP(host)) {
    if (requireLocal) return isLocalProviderHost(host)
    return isLocalProviderHost(host) || !isPrivateAddress(host)
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true })
    if (!records.length) return false
    return records.every((record: any) => {
      const address = String(record.address)
      return requireLocal ? isLocalProviderHost(address) : (isLocalProviderHost(address) || !isPrivateAddress(address))
    })
  } catch {
    // 解析失败时放行，让实际请求自行暴露网络错误；危险字面量地址已在上方拦截
    return true
  }
}

async function validateProviderUrlResolved(value: string) {
  const parsed = validateProviderUrl(value)
  if (!parsed) return null
  if (!(await resolveProviderHost(parsed.hostname, parsed.protocol === 'http:'))) return null
  return parsed
}

async function fetchModels(baseUrl: string, apiKey: string, protocol: string) {
  const remote = await validateProviderUrlResolved(baseUrl)
  if (!remote) return { error: 'Provider URL 无效：公网地址需使用 HTTPS，本地或内网地址可使用 HTTP' }
  const suffix = protocol === 'openai' ? '/models' : '/v1/models'
  const url = remote.toString().replace(/\/+$/, '') + suffix
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const response = await providerFetch(url, {
      headers,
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
  const remote = await validateRemoteUrlResolved(provider.base_url || '')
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
  const imageUrl = await validateRemoteUrlResolved(item.url)
  if (!imageUrl) return { error: 'Provider 返回了不安全的图片地址' }
  const imageResponse = await providerFetch(imageUrl.toString(), { redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!imageResponse.ok) return { error: `下载图片失败: HTTP ${imageResponse.status}` }
  const contentType = imageResponse.headers.get('content-type') || 'image/png'
  const base64 = Buffer.from(await imageResponse.arrayBuffer()).toString('base64')
  return { image: `data:${contentType};base64,${base64}` }
}

export { validateRemoteUrl, validateRemoteUrlResolved, resolvePublicHost, validateProviderUrl, validateProviderUrlResolved, isLocalProviderUrl, providerFetch, fetchModels, generateImage, isPrivateAddress }
module.exports = { validateRemoteUrl, validateRemoteUrlResolved, resolvePublicHost, validateProviderUrl, validateProviderUrlResolved, isLocalProviderUrl, providerFetch, fetchModels, generateImage, isPrivateAddress }
