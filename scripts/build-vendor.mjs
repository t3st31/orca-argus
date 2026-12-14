// Rebuilds vendor/ssh2.cjs: ssh2 1.17.0 bundled into one CommonJS file of plain JavaScript, plus
// vendor/THIRD-PARTY-LICENSES.txt with the license of every package inside it.
//
// ssh2's optional native parts (sshcrypto.node and cpu-features) stay out of the bundle: ssh2
// loads them inside a try/catch and falls back to its JavaScript code without them, which is
// what runs in Orca (plugins must not ship native modules).
//
// Usage: node scripts/build-vendor.mjs   (needs npm; works in a temporary folder)
// With the pinned versions below the output is byte-for-byte the committed file.
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENDOR = path.join(ROOT, 'vendor')
const SSH2 = '1.17.0'
const ESBUILD = '0.25.12'
// ssh2's own dependencies, pinned so the bundle is reproducible.
const PINNED = { asn1: '0.2.6', 'bcrypt-pbkdf': '1.0.2', 'safer-buffer': '2.1.2', tweetnacl: '0.14.5' }

const tmp = mkdtempSync(path.join(os.tmpdir(), 'argus-ssh2-'))
try {
  writeFileSync(
    path.join(tmp, 'package.json'),
    JSON.stringify({ private: true, dependencies: { ssh2: SSH2, esbuild: ESBUILD }, overrides: PINNED }, null, 2)
  )
  writeFileSync(path.join(tmp, 'entry.js'), "module.exports = require('ssh2');\n")
  // --ignore-scripts: ssh2's optional native addons are not compiled (they are left out anyway).
  execSync('npm install --ignore-scripts --no-audit --no-fund --loglevel=error', { cwd: tmp, stdio: 'inherit' })

  const esbuild = path.join(tmp, 'node_modules', 'esbuild', 'bin', 'esbuild')
  const out = path.join(VENDOR, 'ssh2.cjs')
  const args = ['entry.js', '--bundle', '--platform=node', '--format=cjs', '--external:cpu-features', '"--external:*.node"', `"--outfile=${out}"`, '--log-level=warning']
  execSync(`"${process.execPath}" "${esbuild}" ${args.join(' ')}`, { cwd: tmp, stdio: 'inherit' })

  // Every package whose code is in the bundle, with its license text.
  const notices = ['ssh2', ...Object.keys(PINNED)].map((name) => {
    const dir = path.join(tmp, 'node_modules', name)
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f))
    const text = file ? readFileSync(path.join(dir, file), 'utf8').trim() : `License: ${pkg.license}`
    return `${name} ${pkg.version} (${pkg.license ?? 'see below'})\n${'-'.repeat(60)}\n${text}\n`
  })
  writeFileSync(
    path.join(VENDOR, 'THIRD-PARTY-LICENSES.txt'),
    `vendor/ssh2.cjs bundles the following packages. Their licenses follow.\n\n${notices.join('\n\n')}`
  )
  copyFileSync(path.join(tmp, 'node_modules', 'ssh2', 'LICENSE'), path.join(VENDOR, 'ssh2.LICENSE'))

  const sha = createHash('sha256').update(readFileSync(out)).digest('hex')
  console.log(`vendor/ssh2.cjs: ssh2 ${SSH2}, esbuild ${ESBUILD}, sha256 ${sha}`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
