import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const market = 'agent-control-center'
const plugin = `control-center@${market}`

export type BridgeState = { installed: boolean; settingsPath: string; pluginPath: string; adds: string; isPlugin: boolean }

/** Adds or removes the Claude mod in the user's own Claude settings. It runs only after a click. */
export class BridgeInstaller {
  readonly settingsPath: string
  readonly pluginPath: string

  constructor(private readonly dataDir: string, private readonly source: string, claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')) {
    this.settingsPath = join(claudeDir, 'settings.json')
    this.pluginPath = join(dataDir, 'claude-plugin')
  }

  private entries() {
    return { extraKnownMarketplaces: { [market]: { source: { source: 'directory', path: this.pluginPath } } }, enabledPlugins: { [plugin]: true } }
  }
  private readSettings(): any { return existsSync(this.settingsPath) ? JSON.parse(readFileSync(this.settingsPath, 'utf8').replace(/^\uFEFF/, '')) : {} }

  /** True when Claude installed the mod as a plugin, for example from GitHub. Then Claude also updates and removes it. */
  get isPlugin(): boolean {
    if (!existsSync(this.source)) return true
    try {
      const settings = this.readSettings()
      const source = settings.extraKnownMarketplaces?.[market]?.source
      return settings.enabledPlugins?.[plugin] === true && source !== undefined && source.path !== this.pluginPath
    } catch { return false }
  }

  state(): BridgeState {
    let installed = this.isPlugin
    try { installed ||= this.readSettings().enabledPlugins?.[plugin] === true } catch { /* A broken settings file shows an error at install. */ }
    return { isPlugin: this.isPlugin, installed, settingsPath: this.settingsPath, pluginPath: this.pluginPath, adds: JSON.stringify(this.entries(), null, 2) }
  }

  /** Copies the newest mod files. An installed mod gets them at its next start. */
  copyFiles() {
    cpSync(this.source, this.pluginPath, { recursive: true, force: true })
  }

  install() {
    this.copyFiles()
    const settings = this.readSettings()
    const added = this.entries()
    this.write({ ...settings, extraKnownMarketplaces: { ...settings.extraKnownMarketplaces, ...added.extraKnownMarketplaces }, enabledPlugins: { ...settings.enabledPlugins, ...added.enabledPlugins } })
  }

  remove() {
    const settings = this.readSettings()
    delete settings.extraKnownMarketplaces?.[market]
    delete settings.enabledPlugins?.[plugin]
    for (const key of ['extraKnownMarketplaces', 'enabledPlugins']) if (settings[key] && Object.keys(settings[key]).length === 0) delete settings[key]
    this.write(settings)
    rmSync(this.pluginPath, { recursive: true, force: true })
  }

  private write(settings: unknown) {
    mkdirSync(join(this.settingsPath, '..'), { recursive: true })
    if (existsSync(this.settingsPath)) cpSync(this.settingsPath, join(this.dataDir, `claude-settings-backup-${Date.now()}.json`))
    const temporary = `${this.settingsPath}.acc-new`
    writeFileSync(temporary, JSON.stringify(settings, null, 2) + '\n')
    renameSync(temporary, this.settingsPath)
  }
}
