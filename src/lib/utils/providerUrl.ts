/**
 * 判断 Provider base_url 是否指向本地/局域网地址。
 * 与主进程 provider-service 的本地 Provider 策略保持一致，供渲染层决定是否允许空 API Key。
 */
export function isLocalProviderUrl(value: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.username || parsed.password) return false
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host || host.includes('%')) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number)
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  if (host.includes(':')) {
    if (host === '::1') return true
    if (host.startsWith('fc') || host.startsWith('fd')) return true
    const dotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (dotted) return isLocalProviderUrl(`http://${dotted[1]}`)
    const hex = host.match(/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i)
    if (hex) {
      const high = parseInt(hex[1], 16)
      const low = parseInt(hex[2], 16)
      return isLocalProviderUrl(`http://${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
    }
    return false
  }
  // 单标签主机名通常为局域网或容器内服务名（如 ollama）
  return !host.includes('.')
}
