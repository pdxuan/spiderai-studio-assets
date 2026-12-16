/**
 * Bỏ khỏi Python đóng gói những gói mà VieNeu kéo theo nhưng app không bao giờ chạy tới (2026-11-28).
 *
 * `pip install vieneu` kéo cả bản demo web (gradio, fastapi, uvicorn) và bộ xử lý âm thanh đầy đủ (librosa → scipy,
 * scikit-learn, numba, llvmlite, pandas): ~480 MB trên 894 MB của build/python. App chỉ gọi `scripts/vieneu_infer.py`,
 * và vieneu chỉ import librosa trong `try`, thiếu thì lùi về soundfile + soxr (base.py `_load_ref_mono`,
 * v3turbo.py cắt khoảng lặng). Đã thử trên bản Python đã bỏ: fp32, int8 và clone đều ra WAV.
 *
 * `fetch-voice-models.mjs` chạy NGAY SAU bước này bằng chính Python đã bỏ, đọc thử fp32, int8 và clone —
 * nên một gói lỡ bỏ mà thật ra cần thì bản dựng hỏng tại chỗ, không đến tay khách.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

/** Tên gói pip (không phải tên module). */
export const VOICE_UNUSED = ['gradio', 'gradio_client', 'hf_gradio', 'fastapi', 'uvicorn', 'pandas', 'scikit-learn', 'scipy', 'numba', 'llvmlite', 'librosa']

/** Module mà đường đọc giọng THẬT import — không bao giờ được nằm trong VOICE_UNUSED. */
export const VOICE_RUNTIME = ['vieneu', 'onnxruntime', 'numpy', 'soundfile', 'soxr', 'sea_g2p', 'tokenizers', 'huggingface_hub', 'yaml']

/** `env`: để gỡ/thử trong một PYTHONUSERBASE (gói giọng tải sau, build-voice-pack.mjs) thay vì site-packages đi kèm. */
export function slimVoicePython(py, sitePackages, env = process.env) {
  execFileSync(py, ['-m', 'pip', 'uninstall', '-y', ...VOICE_UNUSED], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  // Thư mục `examples/` (mẫu giọng demo) vieneu rải thẳng vào site-packages — không thuộc gói nào để gỡ.
  fs.rmSync(path.join(sitePackages, 'examples'), { recursive: true, force: true })
  // Một thư mục `librosa/` sót lại (chỉ còn cache .nbc của numba) làm `import librosa` THÀNH CÔNG như module rỗng, và
  // khi đó nhánh `except ImportError` của vieneu không chạy. Xoá hẳn để đường lùi soundfile + soxr là đường duy nhất.
  fs.rmSync(path.join(sitePackages, 'librosa'), { recursive: true, force: true })
  execFileSync(py, ['-c', `import ${VOICE_RUNTIME.join(', ')}`], { env, stdio: 'inherit' })
}
