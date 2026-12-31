/** Prices in US dollars for one million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (31 December 2026). */
type Price = { input: number; output: number; reread: number }

const prices: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, reread: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, reread: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, reread: 0.25 },
  'claude-mythos-5-1': { input: 10, output: 50, reread: 0.25 },
  'claude-fable-5': { input: 10, output: 50, reread: 1 },
  'claude-mythos-5': { input: 10, output: 50, reread: 1 },
  'claude-opus-5-6': { input: 4, output: 20, reread: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, reread: 0.2 },
  'claude-opus-5': { input: 5, output: 25, reread: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, reread: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, reread: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, reread: 0.5 },
  'claude-opus-4-5': { input: 5, output: 25, reread: 0.5 },
  'claude-opus-4-1': { input: 15, output: 75, reread: 1.5 },
  'claude-opus-4': { input: 15, output: 75, reread: 1.5 },
  'claude-sonnet-5-6': { input: 2, output: 10, reread: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, reread: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, reread: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, reread: 0.3 },
  'claude-sonnet-4-5': { input: 3, output: 15, reread: 0.3 },
  'claude-sonnet-4': { input: 3, output: 15, reread: 0.3 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, reread: 0.01 },
  'claude-haiku-4-5': { input: 1, output: 5, reread: 0.1 },
}
/** Haiku 5.5 costs five times more when the text it gets is longer than this. */
const longPrompt = 100_000
const longHaikuFactor = 5
const fastFactor = 2
const webSearch = 0.01

export type Usage = {
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_1h_input_tokens?: number }; server_tool_use?: { web_search_requests?: number }; speed?: string
}

/** The same model has names with a date or a size at the end, for example "claude-haiku-4-5-20251001". */
export const plainModel = (model: string) => model.replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')

/** The price of one answer of a model, with the prices of the Claude API. Null for a model that is not in the list. */
export function costOf(model: string, usage: Usage): number | null {
  const name = plainModel(model)
  const price = prices[name]
  if (!price) return null
  const { input_tokens: fresh = 0, output_tokens: written = 0, cache_read_input_tokens: reread = 0, cache_creation_input_tokens: saved = 0 } = usage
  const savedLong = Math.min(saved, usage.cache_creation?.ephemeral_1h_input_tokens ?? 0)
  const input = fresh + (saved - savedLong) * 1.25 + savedLong * 2
  const isLong = name === 'claude-haiku-5-5' && fresh + reread + saved > longPrompt
  const factor = (isLong ? longHaikuFactor : 1) * (usage.speed === 'fast' ? fastFactor : 1)
  return ((input * price.input + reread * price.reread + written * price.output) * factor) / 1_000_000 + (usage.server_tool_use?.web_search_requests ?? 0) * webSearch
}
