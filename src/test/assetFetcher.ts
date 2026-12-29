import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url))

export function assetFetcher(overrides: Record<string, unknown> = {}): typeof fetch {
  return async (input) => {
    const name = String(input).split('/').pop() ?? ''
    const document =
      overrides[name] ?? JSON.parse(readFileSync(`${dataDir}${name}`, 'utf8'))
    return new Response(JSON.stringify(document), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
}
