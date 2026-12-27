// Every document and query goes to the same loopback Ollama installation.
import { ollamaCatalogRequest } from './providers.ts'
import { ollamaOrigin } from './ollama-url.ts'

export type EmbeddingModel = {
  model: string
  digest: string
  dimensions: number
  family: string
}
export type Embeddings = {
  models(): Promise<EmbeddingModel[]>
  embed(
    config: EmbeddingModel,
    texts: string[],
    use: 'document' | 'query',
    signal?: AbortSignal,
  ): Promise<number[][]>
}

const missingModel = 'The selected local embedding model is missing or changed. Choose an installed embedding model in search settings.'
const changedModel = 'Embedding configuration changed. Choose the model again.'
export function embeddingFailure(error: unknown): string {
  if (error instanceof Error) {
    if ([missingModel, changedModel, 'Local model returned invalid vector dimensions.', 'Local model returned an invalid vector.', 'Local model returned an incomplete batch.'].includes(error.message)) return error.message
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'Ollama took too long to load the model or compute embeddings.'
    if (error.message === 'fetch failed') return 'Could not reach local Ollama. Check that Ollama is running.'
  }
  return 'Ollama could not complete the local embedding request.'
}

async function installed(signal?: AbortSignal) {
  const catalog = await ollamaCatalogRequest('tags', undefined, signal)
  if (!Array.isArray(catalog.models))
    throw Error('Local Ollama catalog unavailable.')
  return (
    catalog.models as {
      name: string
      digest: string
      remote_model?: string
      remote_host?: string
    }[]
  ).filter(
    (m) =>
      /^[\w./:-]{1,120}$/.test(m.name) &&
      /^[a-f0-9]{64}$/.test(m.digest) &&
      !m.remote_model &&
      !m.remote_host &&
      !/(?:-cloud|:cloud)(?:$|:)/i.test(m.name),
  )
}

async function describe(model: string, digest: string, signal?: AbortSignal) {
  const info = await ollamaCatalogRequest('show', model, signal)
  if (
    info.remote_model ||
    info.remote_host ||
    !info.capabilities?.includes('embedding')
  )
    return
  const family = info.model_info?.['general.architecture']
  const dimensions = info.model_info?.[family + '.embedding_length']
  if (
    typeof family !== 'string' ||
    !Number.isInteger(dimensions) ||
    dimensions < 1 ||
    dimensions > 8192
  )
    return
  return { model, digest, family, dimensions } as EmbeddingModel
}

export const localEmbeddings: Embeddings = {
  async models() {
    const options = await Promise.all(
      (await installed()).map((m) => describe(m.name, m.digest)),
    )
    return options.filter((v): v is EmbeddingModel => !!v)
  },
  async embed(config, texts, use, signal) {
    const matches = async () =>
      (await installed(signal)).some(
        (m) => m.name === config.model && m.digest === config.digest,
      )
    if (!(await matches()))
      throw Error(missingModel)
    // A tag may be reassigned. Check its local capabilities before sending text.
    const current = await describe(config.model, config.digest, signal)
    if (
      current?.family !== config.family ||
      current.dimensions !== config.dimensions
    )
      throw Error(changedModel)
    const prefix = config.family === 'nomic-bert' ? 'search_' + use + ': ' : ''
    const timeout = AbortSignal.timeout(use === 'document' ? 60000 : 12000)
    const res = await fetch(ollamaOrigin + '/api/embed', {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        input: texts.map((t) => prefix + t),
        truncate: false,
      }),
    })
    if (!res.ok) throw Error('Local embedding request failed.')
    const data = await res.json()
    if (!(await matches()))
      throw Error(
        changedModel,
      )
    return data.embeddings
  },
}

// Toolkit's on-disk vectors are float32, little-endian.
export function embeddingSimilarity(query: number[], norm: number, stored: Uint8Array) {
  const bytes = Buffer.from(stored.buffer, stored.byteOffset, stored.byteLength)
  let dot = 0, squared = 0
  for (let i = 0; i < query.length; i++) {
    const value = bytes.readFloatLE(i * 4)
    dot += value * query[i]
    squared += value * value
  }
  return dot / (Math.sqrt(squared) * norm)
}
