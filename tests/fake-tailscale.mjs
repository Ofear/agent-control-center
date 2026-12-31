#!/usr/bin/env node
// Answers like the real "tailscale" program. Its state is in the file FAKE_TAILSCALE.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = process.env.FAKE_TAILSCALE
const state = { backend: 'Running', web: {}, needsSetup: false, ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) }
const save = () => writeFileSync(file, JSON.stringify(state))
if (state.isBroken) { console.error('failed to connect to local tailscaled'); process.exit(1) }
const [command, ...args] = process.argv.slice(2)
const port = /^--https=(\d+)$/.exec(args.find(arg => arg.startsWith('--https=')) ?? '')?.[1]

if (command === 'status') console.log(JSON.stringify({ BackendState: state.backend, Self: { DNSName: 'pc.example.ts.net.' } }))
else if (command === 'up') { state.backend = 'Running'; save() }
else if (command === 'serve' && args[0] === 'status') console.log(JSON.stringify(Object.keys(state.web).length ? { Web: state.web } : {}))
else if (command === 'serve' && state.backend !== 'Running') { console.error('Tailscale is stopped.'); process.exit(1) }
else if (command === 'serve' && state.needsSetup) console.log('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n')
else if (command === 'serve') {
  if (args.at(-1) === 'off') delete state.web[`pc.example.ts.net:${port}`]
  else state.web[`pc.example.ts.net:${port}`] = { Handlers: { '/': { Proxy: args.at(-1) } } }
  save()
} else process.exit(2)
