import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** All test folders go into one temp folder, and it is deleted at the end. */
export default function setup() {
  const folder = mkdtempSync(join(tmpdir(), 'acc-tests-'))
  Object.assign(process.env, { TMPDIR: folder, TEMP: folder, TMP: folder })
  return async () => {
    await new Promise(resolve => setTimeout(resolve, 1500)) // A closed Claude program still writes its last file.
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
