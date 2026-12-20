// Cover the actual local archive using the desktop CLI's temporary profile.
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
process.env.DSH_CLI='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
assert.ok(existsSync(process.env.DSH_CLI),'未找到本机 dsh Desktop')
process.argv.push('--open','--release')
await import('./smoke-dsh.mjs')
