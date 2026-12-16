/**
 * Cài thử gói vừa dựng ĐÚNG như app (packages/engine/voice-pack.ts installPack): giải bằng tar của hệ thống
 * (Windows: System32\tar.exe) vào thư mục trắng, rồi Python đi kèm với PYTHONUSERBASE = <đó>/user phải import được
 * vieneu TỪ thư mục đó. Gói không qua được bước này thì không tải lên.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'
const py = path.join(ROOT, 'build', 'python', ...(WIN ? ['python.exe'] : ['bin', 'python3']))
const OUT = path.join(ROOT, 'release', 'voice-pack')
const pack = fs.readdirSync(OUT).find((n) => n.startsWith('voice-') && n.endsWith('.tar.gz'))
if (!pack) { console.error('✖ không thấy gói trong release/voice-pack'); process.exit(1) }

const sysTar = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : ''
const tar = sysTar && fs.existsSync(sysTar) ? sysTar : 'tar'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-install-'))
console.log(`── giải ${pack} bằng ${tar}`)
execFileSync(tar, ['-xzf', path.join(OUT, pack), '-C', dir], { stdio: 'inherit' })
const where = execFileSync(py, ['-c', 'import vieneu,os;print(os.path.realpath(vieneu.__file__))'], {
  env: { ...process.env, PYTHONUSERBASE: path.join(dir, 'user'), PYTHONNOUSERSITE: '' }, encoding: 'utf8',
}).trim()
const inside = path.resolve(where).toLowerCase().startsWith(fs.realpathSync.native(dir).toLowerCase())
console.log(`${inside ? '✓' : '✖'} vieneu nạp từ ${where}`)
const hub = fs.readdirSync(path.join(dir, 'hub')).filter((n) => n.startsWith('models--'))
console.log(`${hub.length >= 2 ? '✓' : '✖'} hub: ${hub.join(', ')}`)
if (!inside || hub.length < 2) process.exit(1)
