import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateImage, validateRemoteUrl } from '../../electron/provider-service'

afterEach(() => vi.unstubAllGlobals())

describe('provider network validation', () => {
  it('rejects local, unspecified, and IPv4-mapped private addresses', () => {
    expect(validateRemoteUrl('https://127.0.0.1/v1')).toBeNull()
    expect(validateRemoteUrl('https://0.0.0.0/v1')).toBeNull()
    expect(validateRemoteUrl('https://[::ffff:127.0.0.1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[::ffff:7f00:1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://api.example.com/v1')).not.toBeNull()
  })

  it('rejects an unsafe image provider before making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateImage(
      { base_url: 'http://127.0.0.1:8080', api_key: 'secret' },
      'image-model', 'prompt', {}, 'openai',
    )

    expect(result).toEqual({ error: 'Provider URL 必须是 HTTPS 公网地址' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not follow image-generation redirects with the provider key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      statusText: 'Found',
      json: () => Promise.resolve({}),
    })
    vi.stubGlobal('fetch', fetchMock)

    await generateImage(
      { base_url: 'https://api.example.com/v1', api_key: 'secret' },
      'image-model', 'prompt', {}, 'openai',
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/images/generations',
      expect.objectContaining({ redirect: 'error' }),
    )
  })
})
