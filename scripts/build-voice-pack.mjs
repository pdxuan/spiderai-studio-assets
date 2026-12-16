/**
 * Dựng GÓI GIỌNG cho máy này (E3) — thứ app tải về sau khi cài, thay cho việc nhét VieNeu vào bộ cài.
 *
 *   node scripts/build-voice-pack.mjs            # → release/voice-pack/<key>.tar.gz + manifest.json (gộp)
 *
 * Python đi kèm (build/python, KHÔNG có vieneu) cài vieneu vào một PYTHONUSERBASE riêng — đúng chỗ app sẽ giải nén
 * nó — bỏ các gói thừa, rồi `fetch-voice-models.mjs` chạy thử fp32/int8/clone bằng chính bộ đó để lấy model. Gói nào
 * không đọc được thành tiếng thì không ra đời. Dựng trên từng nền tảng (thư viện native), rồi tải các tệp trong
 * release/voice-pack lên bản phát hành `voice-pack-v1` của repo công khai `spiderai-studio-assets`:
 *
 *   gh release upload voice-pack-v1 release/voice-pack/* --repo pdxuan/spiderai-studio-assets --clobber
 *
 * manifest.json là của chung mọi nền tảng: tải bản hiện có về release/voice-pack trước khi dựng trên máy thứ hai.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { slimVoicePython } from './slim-voice-python.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'
const py = path.join(ROOT, 'build', 'python', ...(WIN ? ['python.exe'] : ['bin', 'python3']))
const STAGE = path.join(ROOT, 'build', 'voice-pack')
const OUT = path.join(ROOT, 'release', 'voice-pack')
if (!fs.existsSync(py)) { console.error('✖ chưa có build/python — chạy `node scripts/fetch-python.mjs` trước'); process.exit(1) }

fs.rmSync(STAGE, { recursive: true, force: true })
fs.mkdirSync(path.join(STAGE, 'user'), { recursive: true })
const env = { ...process.env, PYTHONUSERBASE: path.join(STAGE, 'user'), PYTHONNOUSERSITE: '' }
const run = (args) => execFileSync(py, args, { env, stdio: 'inherit' })
const ask = (code) => execFileSync(py, ['-B', '-c', code], { env, encoding: 'utf8' }).trim()

try { execFileSync(py, ['-c', 'import vieneu'], { stdio: 'ignore', env: { ...process.env, PYTHONNOUSERSITE: '1' } }); console.error('✖ build/python đã có sẵn vieneu — dựng lại không có giọng: node scripts/fetch-python.mjs --force'); process.exit(1) } catch { /* đúng: Python trần */ }

console.log('── cài vieneu vào PYTHONUSERBASE riêng')
// mac Intel: llvmlite ≥0.46 không còn wheel macosx x86_64, pip dựng từ nguồn và chết (cần LLVM). numba/llvmlite chỉ là
// phụ thuộc kéo theo, bị slimVoicePython bỏ ngay sau đó — ghim bản cuối còn wheel là đủ (đo trên macos-15-intel 2026-12-16).
// tokenizers 1.0 (2026-12) bỏ Tokenizer.encode mà vieneu vẫn gọi → giọng chết ở câu đầu; ghim ở mọi nền tảng.
const pins = ['tokenizers<1', ...(process.platform === 'darwin' && process.arch === 'x64' ? ['llvmlite<0.46', 'numba<0.63'] : [])]
const cons = path.join(STAGE, 'constraints.txt')
if (pins.length) fs.writeFileSync(cons, pins.join('\n') + '\n')
run(['-m', 'pip', 'install', '--user', '--no-warn-script-location', ...(pins.length ? ['-c', cons] : []), 'vieneu'])
if (pins.length) fs.rmSync(cons)
const site = ask('import site;print(site.getusersitepackages())')
slimVoicePython(py, site, env)
const vieneu = ask('import importlib.metadata as m;print(m.version("vieneu"))')

console.log('── model (chạy thử bằng chính bộ vừa cài)')
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'fetch-voice-models.mjs'), '--force'], { cwd: ROOT, env, stdio: 'inherit' })
fs.cpSync(path.join(ROOT, 'build', 'hf-hub'), path.join(STAGE, 'hub'), { recursive: true })
fs.rmSync(path.join(STAGE, 'hub', 'fetched.json'), { force: true })
// Lối pip chạy thử để lại __pycache__ cho đúng bản Python này — giữ, khỏi biên dịch lại trên máy khách.
fs.writeFileSync(path.join(STAGE, 'NOTICE.txt'), [
  'Gói giọng Việt của SpiderAI Studio. Các phần trong gói, đều theo Apache License 2.0:',
  `  vieneu ${vieneu} (PyPI) — https://pypi.org/project/vieneu/`,
  '  pnnbao-ump/VieNeu-TTS-v3-Turbo — https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo',
  '  OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX — https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX',
  'Các thư viện Python khác giữ giấy phép riêng trong thư mục *.dist-info của chúng.', '',
].join('\n'))

const minor = ask('import sys;print("%d.%d"%sys.version_info[:2])')
const key = `${process.platform}-${process.arch}-py${minor.replace('.', '')}`
const file = `voice-${key}.tar.gz`
fs.mkdirSync(OUT, { recursive: true })
console.log(`── đóng ${file}`)
// Windows: tar.exe của hệ thống (bsdtar) chết khi nén cây này — mã 0xC0000005 (access violation), không một dòng lỗi
// (đo trên GitHub windows-latest 2026-12-16). Nén bằng tarfile của chính Python đi kèm: cùng định dạng tar.gz.
if (WIN) {
  execFileSync(py, ['-c', 'import os,sys,tarfile\nwith tarfile.open(sys.argv[1], "w:gz", compresslevel=6) as t:\n  for n in ("user", "hub", "NOTICE.txt"): t.add(os.path.join(sys.argv[2], n), arcname=n)', path.join(OUT, file), STAGE], { env, stdio: 'inherit' })
} else {
  execFileSync('tar', ['-czf', path.join(OUT, file), '-C', STAGE, 'user', 'hub', 'NOTICE.txt'], { stdio: 'inherit' })
}
const buf = fs.readFileSync(path.join(OUT, file))
const entry = { file, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length, vieneu, builtAt: new Date().toISOString() }
const mPath = path.join(OUT, 'manifest.json')
const manifest = (() => { try { return JSON.parse(fs.readFileSync(mPath, 'utf8')) } catch { return { tag: 'voice-pack-v1', packs: {} } } })()
manifest.packs[key] = entry
fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + '\n')
console.log(`✓ ${file} ${(entry.size / 1024 / 1024).toFixed(0)} MB · sha256 ${entry.sha256.slice(0, 12)}… · manifest có ${Object.keys(manifest.packs).join(', ')}`)
