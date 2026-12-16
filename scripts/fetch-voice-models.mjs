/**
 * Stage the VieNeu model files for the installer (ADR 0066).
 *
 * The voice package alone is not enough: on first synth VieNeu pulls ~570 MB of ONNX weights from
 * Hugging Face, so a "ready" install still needed the network — and the first preview a buyer
 * clicked hung for minutes. The build fetches them here and ships them; `bundled-seed.ts` links
 * them into the user's HF cache on first boot.
 *
 *   node scripts/fetch-voice-models.mjs [--force]    # → build/hf-hub/models--<org>--<name>
 *
 * The files are fetched by RUNNING the shipped interpreter on `vieneu_infer.py` — the same script
 * the app runs — once per precision (fp32 default, int8 the fast option) and once as a clone (which
 * needs the separate voice encoder). That downloads exactly what the app will ask for, and doubles
 * as proof that build/python can actually speak.
 *
 * Shipped layout: `refs/main` + `snapshots/<commit>/` with REAL files, no `blobs/`. huggingface_hub
 * reads the snapshot file directly when it exists, and symlinks into blobs/ would not survive the
 * packager (and onnxruntime refuses them anyway — see vieneu_infer.py).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HUB = path.join(ROOT, 'build', 'hf-hub')
const WORK = path.join(ROOT, 'build', 'cache', 'voice-check')
const py = path.join(ROOT, 'build', 'python', ...(process.platform === 'win32' ? ['python.exe'] : ['bin', 'python3']))
const MARK = path.join(HUB, 'fetched.json')
// Bump when the set of runs below changes, so an old staging is refetched rather than trusted.
const RECIPE = 'v3turbo:fp32+int8+clone/1'

if (!fs.existsSync(py)) { console.error('✖ build/python chưa có — chạy `node scripts/fetch-python.mjs --with-voice` trước'); process.exit(1) }
try { execFileSync(py, ['-c', 'import vieneu'], { stdio: 'ignore' }) } catch {
  console.error('✖ build/python chưa có vieneu — chạy `node scripts/fetch-python.mjs --with-voice`'); process.exit(1)
}

const marked = (() => { try { return JSON.parse(fs.readFileSync(MARK, 'utf8')).recipe } catch { return null } })()
if (marked === RECIPE && !process.argv.includes('--force')) {
  console.log(`✓ build/hf-hub đã có (${RECIPE}) — dùng --force để tải lại`)
  process.exit(0)
}

fs.rmSync(HUB, { recursive: true, force: true })
fs.rmSync(WORK, { recursive: true, force: true })
fs.mkdirSync(HUB, { recursive: true })
fs.mkdirSync(WORK, { recursive: true })

const env = { ...process.env, HF_HUB_CACHE: HUB, HF_HUB_OFFLINE: '0', TRANSFORMERS_OFFLINE: '0', PYTHONIOENCODING: 'utf-8' }
delete env.HF_HOME
const text = path.join(WORK, 'line.txt')
fs.writeFileSync(text, 'Xin chào, đây là giọng đọc đi kèm SpiderAI Studio.')
const run = (label, extra) => {
  const out = path.join(WORK, `${label}.wav`)
  console.log(`  · ${label}…`)
  execFileSync(py, [path.join(ROOT, 'scripts', 'vieneu_infer.py'), '--text-file', text, '--out', out, ...extra], { env, stdio: ['ignore', 'inherit', 'inherit'] })
  if (!fs.existsSync(out) || fs.statSync(out).size < 10_000) throw new Error(`${label}: không ra được tệp âm thanh`)
  return out
}
const fp32 = run('fp32', ['--precision', 'fp32'])
run('int8', ['--precision', 'int8'])
run('clone', ['--precision', 'fp32', '--ref', fp32])

// Make every snapshot entry a real file, then drop what the app never reads.
let files = 0
const deref = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isSymbolicLink()) {
      const target = fs.realpathSync(p)
      fs.unlinkSync(p)
      if (fs.statSync(target).isDirectory()) fs.cpSync(target, p, { recursive: true, dereference: true })
      else fs.copyFileSync(target, p)
      files++
    } else if (e.isDirectory()) deref(p)
    else files++
  }
}
const repos = fs.readdirSync(HUB).filter((n) => n.startsWith('models--'))
for (const repo of repos) {
  deref(path.join(HUB, repo, 'snapshots'))
  for (const junk of ['blobs', '.no_exist']) fs.rmSync(path.join(HUB, repo, junk), { recursive: true, force: true })
}
// huggingface_hub keeps blobs per repo in older releases and in one shared HUB/blobs in newer ones.
for (const junk of ['.locks', 'blobs']) fs.rmSync(path.join(HUB, junk), { recursive: true, force: true })
// huggingface_hub writes its files read-only; the packager has to be able to copy and stamp them.
const writable = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) writable(p); else fs.chmodSync(p, 0o644) } }
writable(HUB)
fs.writeFileSync(MARK, JSON.stringify({ recipe: RECIPE, repos, at: new Date().toISOString() }, null, 2))

const size = (d) => fs.readdirSync(d, { withFileTypes: true })
  .reduce((a, e) => a + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0)
console.log(`✓ build/hf-hub = ${(size(HUB) / 1024 / 1024).toFixed(0)} MB, ${files} tệp, ${repos.length} repo: ${repos.join(', ')}`)
