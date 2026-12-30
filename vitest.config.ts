import { defineConfig } from 'vitest/config'
import { join } from 'node:path'
const here = (name: string) => join(import.meta.dirname, 'packages', name, 'src/index.ts')
export default defineConfig({ resolve: { alias: Object.fromEntries(['core', 'adapters', 'project-graph', 'policy', 'service'].map(name => [`@acc/${name}`, here(name)])) }, test: { globalSetup: 'tests/clean-up.ts', include: ['tests/unit/**/*.test.ts', 'tests/engine/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 } })
