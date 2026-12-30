import { rmSync } from 'node:fs'

export default function teardown() {
  rmSync(process.env.ACC_TEST_HOME!, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
