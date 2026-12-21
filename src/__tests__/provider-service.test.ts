import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchModels, generateImage, validateRemoteUrl } from '../../electron/provider-service'

afterEach(() => vi.unstubAllGlobals())

describe('provider network validation', () => {
  it('rejects local, unspecified, and embedded private IP addresses', () => {
    expect(validateRemoteUrl('https://127.0.0.1/v1')).toBeNull()
    expect(validateRemoteUrl('https://0.0.0.0/v1')).toBeNull()
    expect(validateRemoteUrl('https://[::ffff:127.0.0.1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[::ffff:7f00:1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[fc00::1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[fc00:0000:0000:0000:0000:0000:0000:0001]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[fe80:0000:0000:0000:0000:0000:0000:0001]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[::192.168.1.1]/v1')).toBeNull()
    expect(validateRemoteUrl('https://[ff02::1]/v1')).toBeNull()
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

  it('uses the correct OpenAI models endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: [{ id: 'model-1' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await fetchModels('https://api.example.com/v1', 'test-key', 'openai')

    expect(result).toEqual({ models: ['model-1'] })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/models',
      expect.objectContaining({ redirect: 'error' }),
    )
  })

  it('surfaces the underlying network error code', async () => {
    const failure = new Error('fetch failed') as Error & { cause: { code: string } }
    failure.cause = { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' }
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure))

    await expect(fetchModels('https://api.example.com/v1', 'test-key', 'openai'))
      .resolves.toEqual({ error: 'fetch failed (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)' })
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
