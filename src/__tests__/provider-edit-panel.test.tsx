import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import ProviderEditPanel from '../components/models/ProviderEditPanel'
import type { ProviderItem } from '../pages/ModelsPage'

const provider: ProviderItem = {
  key: 'test',
  name: 'Test',
  type: 'openai',
  baseUrl: 'https://example.com/v1',
  apiKey: '',
  models: [],
  selectedModel: '',
}

function renderPanel(item: ProviderItem, fetchError = '') {
  return renderToStaticMarkup(
    <ProviderEditPanel
      item={item}
      enabled=""
      fetching={null}
      fetchError={fetchError}
      presets={[provider]}
      onUpdate={vi.fn()}
      onFetch={vi.fn()}
      onSetEnabled={vi.fn()}
      onRemoveCustom={vi.fn()}
    />,
  )
}

describe('ProviderEditPanel', () => {
  it('explains why fetching is disabled for an empty API key', () => {
    const html = renderPanel({ ...provider, apiKey: '  ' })

    expect(html).toContain('请先填写 API Key')
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it('shows fetch errors next to the provider', () => {
    const html = renderPanel({ ...provider, apiKey: 'test-key' }, '接口未返回可用模型')

    expect(html).toContain('role="alert"')
    expect(html).toContain('接口未返回可用模型')
  })
})
