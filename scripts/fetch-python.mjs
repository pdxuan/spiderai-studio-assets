/**
 * Fetch a self-contained Python for the desktop build.
 *
 * The Vietnamese voice (VieNeu) is a pip package, and a buyer's machine has no Python. Today the
 * app reports "chưa cấu hình VIENEU_PYTHON" and the "Install" button shells out to `pip`, which
 * does not exist — so the headline feature is unreachable for exactly the people who paid for it.
 *
 * Python's official *embeddable* distribution is a ~11MB zip that runs from a folder with no
 * installer and no registry, which is what makes it shippable. It arrives deliberately crippled:
 * no pip, and a `._pth` file that switches off normal module lookup. Both are fixed here, at BUILD
 * time, so first run needs the network only for the packages themselves.
 *
 *   node scripts/fetch-python.mjs            # → build/python/python.exe       (Windows)
 *                                            # → build/python/bin/python3      (macOS / Linux)
 *
 * macOS and Linux have no official embeddable zip. They use python-build-standalone (the relocatable
 * CPython builds uv and Rye ship): an `install_only` tarball that unpacks to `python/` with pip
 * already inside. Build each platform on that platform — the interpreter is native code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = '3.11.9'          // 3.11: the newest line every VieNeu/onnxruntime wheel covers
const DEST = path.join(ROOT, 'build', 'python')
const CACHE = path.join(ROOT, 'build', 'cache')
const ZIP = path.join(CACHE, `python-${VERSION}-embed-amd64.zip`)
const WIN = process.platform === 'win32'
/** The interpreter inside DEST — the same relative path `bundledPython()` looks for at runtime. */
const py = path.join(DEST, ...(WIN ? ['python.exe'] : ['bin', 'python3']))

// python-build-standalone: release tag that carries VERSION, and the target triple per platform.
const PBS_TAG = '20240726'
const PBS_TRIPLE = {
  'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu',
}[`${process.platform}-${process.arch}`]

async function download(url, to) {
  process.stdout.write(`  ↓ ${path.basename(to)} … `)
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`)
  fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()))
  console.log(`${(fs.statSync(to).size / 1024 / 1024).toFixed(1)} MB`)
}

/**
 * What the shipped interpreter carries.
 *
 * This must be DECLARED, not inherited. build/python is reused between builds and the app's own
 * "Install" button pip-installs into it — so whatever anyone happened to click while testing ended
 * up inside the installer. That is how `yt-dlp` got shipped without a decision, and it means two
 * people running `pnpm dist:win` produce different installers.
 *
 * yt-dlp is 3 MB and Recap is dead without it, so it travels by default.
 * VieNeu (giọng Việt) is +764 MB unpacked — a judgment call between a 233 MB installer that needs
 * one click of internet and a ~600 MB one that works offline on day one. Pass --with-voice to ship
 * it; otherwise the buyer gets it from Cài đặt → Công cụ, which is verified to work.
 */
// curl_cffi cho TikTok: extractor của nó cần "impersonation" (giả chữ ký TLS của trình duyệt);
// thiếu thì yt-dlp báo "no impersonate target is available" rồi chết ở "Unexpected response from
// webpage request". Ghim <0.16 vì yt-dlp chỉ nhận 0.10.x–0.15.x — bản mới hơn cài được nhưng
// yt-dlp từ chối nạp, nên nhìn như chưa cài gì.
const PRELOAD = ['yt-dlp', 'curl_cffi>=0.10,<0.16']
// tokenizers 1.0 bỏ Tokenizer.encode mà vieneu vẫn gọi (đo 2026-12-16) — ghim cùng vieneu ở mọi chỗ cài.
if (process.argv.includes('--with-voice')) PRELOAD.push('vieneu', 'tokenizers<1')

const manifestPath = path.join(DEST, 'preload.json')
// `slim-1`: đổi danh sách gói bỏ (slim-voice-python.mjs) thì tăng số, để build/python cũ được dựng lại.
// `usersite-1` (Windows): build/python cũ chưa có sitecustomize.py bật user site (python-user-site.mjs) → dựng lại.
const declared = JSON.stringify([...(PRELOAD.includes('vieneu') ? [...PRELOAD, 'slim-1'] : PRELOAD), ...(WIN ? ['usersite-1'] : [])])
const current = (() => { try { return fs.readFileSync(manifestPath, 'utf8').trim() } catch { return null } })()

if (fs.existsSync(py) && !process.argv.includes('--force')) {
  if (current === declared) {
    console.log(`✓ build/python đã có, đúng danh sách: ${PRELOAD.join(', ')} (dùng --force để dựng lại)`)
    process.exit(0)
  }
  // Sai danh sách (hoặc có thứ lạ do test cài vào) → dựng lại, không đoán.
  console.log(`⚠ build/python chứa ${current || '(không rõ)'}, cần ${declared} — dựng lại từ đầu`)
}

fs.mkdirSync(CACHE, { recursive: true })
fs.rmSync(DEST, { recursive: true, force: true })
fs.mkdirSync(DEST, { recursive: true })

if (WIN) {
  if (!fs.existsSync(ZIP)) await download(`https://www.python.org/ftp/python/${VERSION}/python-${VERSION}-embed-amd64.zip`, ZIP)

  // tar.exe (bsdtar, mở được .zip) có sẵn trong Windows 10+. KHÔNG dùng `powershell Expand-Archive`: chạy từ
  // PowerShell 7, PSModulePath của bản 7 làm powershell 5.1 nạp nhầm module Archive → "Cannot find an overload for
  // ExtractToDirectory", lỗi không dừng lệnh nên script đi tiếp với thư mục rỗng (đo trên GitHub windows-latest 2026-12-16).
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  execFileSync(fs.existsSync(tar) ? tar : 'tar', ['-xf', ZIP, '-C', DEST], { stdio: 'inherit' })
  if (!fs.existsSync(py)) { console.error(`✖ Giải nén xong nhưng không thấy ${py}`); process.exit(1) }

  // The embeddable build ships a `._pth` that disables site-packages, so anything pip installs would
  // be invisible to the interpreter. Uncommenting `import site` restores normal lookup.
  for (const f of fs.readdirSync(DEST).filter((n) => n.endsWith('._pth'))) {
    const p = path.join(DEST, f)
    const patched = fs.readFileSync(p, 'utf8').replace(/^#\s*import site\s*$/m, 'import site')
    fs.writeFileSync(p, patched.includes('import site') ? patched : patched + '\nimport site\n')
    console.log(`  · ${f}: bật site-packages`)
  }
  // ._pth còn làm Python chạy isolated → user site (PYTHONUSERBASE, nơi app cài gói thêm và gói giọng) bị tắt.
  const { writeUserSiteCustomize } = await import('./python-user-site.mjs')
  writeUserSiteCustomize(DEST)
  console.log('  · sitecustomize.py: bật user site khi có PYTHONUSERBASE')

  const getPip = path.join(CACHE, 'get-pip.py')
  if (!fs.existsSync(getPip)) await download('https://bootstrap.pypa.io/get-pip.py', getPip)

  console.log('  · cài pip…')
  execFileSync(py, [getPip, '--no-warn-script-location'], { stdio: 'inherit' })
} else {
  if (!PBS_TRIPLE) { console.error(`✖ Chưa hỗ trợ đóng gói Python cho ${process.platform}-${process.arch}`); process.exit(1) }
  const name = `cpython-${VERSION}+${PBS_TAG}-${PBS_TRIPLE}-install_only.tar.gz`
  const tgz = path.join(CACHE, name)
  if (!fs.existsSync(tgz)) await download(`https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/${encodeURIComponent(name)}`, tgz)
  // The tarball's top folder is `python/`, so unpacking into build/ lands it exactly at DEST.
  execFileSync('tar', ['-xzf', tgz, '-C', path.dirname(DEST)], { stdio: 'inherit' })
  if (!fs.existsSync(py)) { console.error(`✖ Giải nén xong nhưng không thấy ${py}`); process.exit(1) }
}

for (const pkg of PRELOAD) {
  console.log(`  · cài sẵn ${pkg}…`)
  execFileSync(py, ['-m', 'pip', 'install', '-U', '--no-warn-script-location', pkg], { stdio: 'inherit' })
}
if (PRELOAD.includes('vieneu')) {
  const { slimVoicePython, VOICE_UNUSED } = await import('./slim-voice-python.mjs')
  console.log(`  · bỏ gói giọng không dùng: ${VOICE_UNUSED.join(', ')}`)
  slimVoicePython(py, path.join(DEST, ...(process.platform === 'win32' ? ['Lib', 'site-packages'] : ['lib', `python${VERSION.split('.').slice(0, 2).join('.')}`, 'site-packages'])))
}
fs.writeFileSync(manifestPath, declared)

const check = execFileSync(py, ['-m', 'pip', '--version'], { encoding: 'utf8' }).trim()
const size = (d) => fs.readdirSync(d, { withFileTypes: true })
  .reduce((a, e) => a + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0)
console.log(`\n✓ ${check}`)
console.log(`✓ build/python = ${(size(DEST) / 1024 / 1024).toFixed(1)} MB`)
