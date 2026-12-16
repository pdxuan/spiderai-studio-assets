"""
VieNeu-TTS runner — local Vietnamese TTS + voice cloning ($0, CPU/ONNX, Apache-2.0).
Bilingual En-Vi code-switching (v2+): English words are read naturally inside Vietnamese
sentences. Reads text from a UTF-8 file (avoids Windows stdin encoding issues), synthesizes
with a preset voice OR clones a reference clip, writes a 48kHz WAV.

Modes:
  one-shot : python vieneu_infer.py --text-file in.txt --out out.wav --voice "Thái Sơn"
             python vieneu_infer.py --text-file in.txt --out out.wav --ref ref.wav   # clone
  batch    : python vieneu_infer.py --batch items.json    # [{"text","out"}, …] one model load, many WAVs
  serve    : python vieneu_infer.py --serve               # persistent worker: model loaded ONCE,
             JSON requests on stdin {"id","text","out","voice"?,"ref"?} → {"id","ok"|"error"} on stdout.
             (Passing the voice/ref per-request as JSON also sidesteps the Windows Unicode-argv bug
             that broke accented preset names like "Thái Sơn" when launched via a child process.)
"""
import sys, io, os, argparse, json, unicodedata
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8")
# stdin too: the serve loop reads JSON requests whose voice names carry Vietnamese diacritics
# ("Thái Sơn"). Without forcing utf-8, Windows decodes the pipe with the locale codepage and
# mangles them ("Th�i Son" → "voice not found"). Mirror the stdout/stderr wrapping above.
sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8", newline="")
# Use the locally cached ONNX model — skip HuggingFace Hub network checks on every synth (a slow/
# offline connection otherwise hung each preview for minutes). Set HF_HUB_OFFLINE=0 to fetch anew.
# Only once the model IS cached: forcing offline on a fresh machine meant the first synth could never
# download it, and every voice failed with LocalEntryNotFoundError.
# v3turbo pulls two repos on first load (backbone + audio codec); both must be there.
def _model_cached():
    hub = os.environ.get("HF_HUB_CACHE") or os.path.join(
        os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface"), "hub")
    return all(os.path.isdir(os.path.join(hub, repo, "snapshots")) for repo in (
        "models--pnnbao-ump--VieNeu-TTS-v3-Turbo", "models--OpenMOSS-Team--MOSS-Audio-Tokenizer-Nano-ONNX"))
if _model_cached():
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

ap = argparse.ArgumentParser()
ap.add_argument("--serve", action="store_true", help="persistent worker: JSON lines on stdin, model loaded once")
ap.add_argument("--text-file", default=None)
ap.add_argument("--out", default=None)
ap.add_argument("--batch", default=None)  # JSON file: [{"text":..,"out":..}, ..] — ONE model load, many WAVs
ap.add_argument("--voice", default="Thái Sơn")
ap.add_argument("--ref", default=None)  # reference wav → zero-shot clone
ap.add_argument("--precision", default="fp32")  # fp32 (max quality, DEFAULT) | int8 (fast/small). ONNX/CPU only; GPU is always fp32/bf16.
a = ap.parse_args()

# In serve mode, point the library's stdout noise at stderr BEFORE loading so stdout carries only
# protocol JSON (the node worker parses it line-by-line).
_real_out = sys.stdout
if a.serve:
    sys.stdout = sys.stderr

def _materialize_hf_symlinks():
    """macOS/Linux: make the HF snapshot files real (hard-linked) instead of symlinks.

    The HF cache stores each snapshot file as a SYMLINK into blobs/<hash>. onnxruntime (>=1.2x)
    resolves a model's real path and rejects an external-data file (vieneu_backbone_shared.data)
    that "escapes the model directory" — and every blob is its own path, so it always does. Windows
    never hit this: without symlink privilege HF writes real files into the snapshot. Hard links give
    the same layout here with no extra disk. Scoped to the files VieNeu downloads, not the whole cache.
    """
    if os.name == "nt":
        return
    import shutil
    try:
        import huggingface_hub
    except ImportError:   # no hub (stubbed engine, local model dir) → nothing to patch
        return

    def _deref_dir(d):
        for name in os.listdir(d):
            p = os.path.join(d, name)
            if not os.path.islink(p):
                continue
            target = os.path.realpath(p)
            if not os.path.isfile(target):
                continue
            tmp = p + ".deref-tmp"
            try:
                try:
                    os.link(target, tmp)
                except OSError:
                    shutil.copy2(target, tmp)   # blobs on another filesystem
                os.replace(tmp, p)
            except OSError:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    _orig = huggingface_hub.hf_hub_download

    def hf_hub_download(*args, **kwargs):
        path = _orig(*args, **kwargs)
        try:
            _deref_dir(os.path.dirname(str(path)))
        except OSError:
            pass
        return path

    # vieneu does `from huggingface_hub import hf_hub_download` at call time, so the module attribute
    # is what it picks up.
    huggingface_hub.hf_hub_download = hf_hub_download


_materialize_hf_symlinks()

from vieneu import Vieneu
# Backend/device are env-driven so the SAME script serves both engines:
#   • default (VIENEU_BACKEND=onnx, VIENEU_DEVICE=cpu): torch-free CPU int8 — the minimal install,
#     ~3-4s/synth, no GPU/torch needed.
#   • VIENEU_BACKEND=pytorch VIENEU_DEVICE=cuda: the dedicated GPU venv (torch≥2.4, cu124) — fp32/bf16
#     on the RTX, ~2s/synth AND higher quality than int8. Cloned voices are ref-wavs passed per
#     request, so the GPU venv needs no voice migration (ADR 0021 follow-up).
_backend = os.environ.get("VIENEU_BACKEND", "onnx").lower()
_device = os.environ.get("VIENEU_DEVICE", "cpu").lower()
if _backend == "pytorch":
    tts = Vieneu("v3turbo", backend="pytorch", device=_device)   # precision is an ONNX-only knob
else:
    # precision int8 ≈ 3x faster/frame, 4x smaller (ONNX/CPU path).
    tts = Vieneu("v3turbo", backend="onnx", precision=a.precision)


# English→Vietnamese phoneticizer (shared with F5). VieNeu v3 is natively BILINGUAL (En-Vi
# code-switch via sea-g2p), so it reads English better on its OWN than after transliteration —
# rewriting "frontier" → "phơ ron ti ơ" actually made it sound robotic. So englishify is OFF by
# default for VieNeu (native reading); opt IN with VIENEU_ENGLISHIFY=1 only if you want the old
# transliteration behaviour.
try:
    from vn_englishify import englishify as _englishify
except Exception:
    _englishify = None
_ENGLISHIFY_ON = os.environ.get("VIENEU_ENGLISHIFY", "0") != "0"

# ── English-orthography fix for the native reader (root-cause fix) ─────────────────────────────
# VieNeu's g2p (sea-g2p) reads real English words correctly (frontier→/fɹʌntˈɪɹ/, Docker→/dˈɑːkɚ/),
# but a token with INVALID English orthography — 'q' not followed by 'u' (Qwen, Qoder) — can't be
# phonemized as a word, so it falls back to spelling it letter-by-letter ("Qwen" → "Q-W-E-N" →
# "Q đơ quen"). Vietnamese ALWAYS writes q as "qu" (quả, quê, Quốc), so mapping a WORD-shaped token's
# non-"qu" q → k is safe for Vietnamese and lets the g2p read the brand as a word (Qwen → Kwen →
# /kwɛn/). All-caps acronyms (QA) are left alone.
import re as _re
_Q_NOT_U = _re.compile(r"[Qq](?![Uu])")


def _fix_en_orthography(text):
    # Fallback rule-only repair if the full g2p_repair module can't load: q not before u → k.
    def _tok(m):
        t = m.group(0)
        if t.isupper() or not any(c.islower() for c in t):
            return t
        return _Q_NOT_U.sub(lambda mm: "K" if mm.group().isupper() else "k", t)
    return _re.sub(r"\S+", _tok, text)


# Full detect→repair→verify→cache pipeline (topic-agnostic; fixes letter-spelled English brands in
# any content, keeps everything else native). Falls back to the rule-only fix if it can't import.
try:
    import g2p_repair as _g2p_repair
except Exception:
    _g2p_repair = None


def _fetch_once_if_missing(fn):
    """Chạy `fn`; nếu nó cần một file model chưa có trong cache thì tắt offline MỘT lần rồi chạy lại.

    Offline chỉ được bật khi backbone + codec giải mã đã có (xem `_model_cached`), nhưng đọc bằng giọng
    CLONE còn cần bộ mã hoá giọng mẫu (`VieNeu-Codec`) — model mà giọng dựng sẵn không bao giờ dùng, nên
    trên máy mới nó chưa từng được tải. Đo 2026-10-26: clone đầu tiên ngã với LocalEntryNotFoundError.
    """
    try:
        return fn()
    except Exception as e:
        if "local cache" not in str(e) and type(e).__name__ != "LocalEntryNotFoundError":
            raise
        os.environ["HF_HUB_OFFLINE"] = "0"; os.environ["TRANSFORMERS_OFFLINE"] = "0"
        try:
            import huggingface_hub.constants as _hc
            _hc.HF_HUB_OFFLINE = False
        except Exception:
            pass
        return fn()


def synth_to(text, out, voice=None, ref=None):
    if _englishify and _ENGLISHIFY_ON:
        text = _englishify(text)
    # Native reader: catch + repair only the words sea-g2p would letter-spell ("Qwen" → "Q đơ quen").
    if _g2p_repair is not None:
        try:
            text = _g2p_repair.repair(text)
        except Exception:
            text = _fix_en_orthography(text)
    else:
        text = _fix_en_orthography(text)
    if ref:
        # denoise=False: clone reference clips are ALREADY cleaned by the clone pipeline (demucs
        # vocal isolation + trim), so re-denoising each synth just doubled the time (~8.6s → ~4.4s).
        audio = _fetch_once_if_missing(lambda: tts.infer(text, ref_audio=ref, denoise=False))
    else:
        # NFC-normalize so an accented preset name ("Thái Sơn") matches the package's voice list
        # regardless of the Unicode form it arrived in (NFD vs NFC).
        audio = tts.infer(text, voice=unicodedata.normalize("NFC", voice or "Thái Sơn"))
    tts.save(audio, out)


if a.serve:
    try:
        from _parent_watch import watch_parent
        watch_parent()  # self-reap if the node parent is force-killed (ADR 0021)
    except Exception:
        pass  # watchdog is best-effort; EOF on stdin is the primary reaper
    def emit(o):
        _real_out.write(json.dumps(o) + "\n")
        _real_out.flush()
    emit({"ready": True})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            t = str(req.get("text", "")).strip()
            if not t:
                raise ValueError("empty text")
            synth_to(t, req["out"], voice=req.get("voice") or a.voice, ref=req.get("ref") or a.ref)
            emit({"id": rid, "ok": True})
        except Exception as e:  # one bad request must not kill the worker
            emit({"id": rid, "ok": False, "error": str(e)[:300]})
    sys.exit(0)

if a.batch:
    with open(a.batch, encoding="utf-8") as f:
        items = json.load(f)
    # Loading the model once and looping here is why batch mode exists: a fresh process per
    # line spent ~15s reloading the ONNX model (making a 39-line recap ~12 min instead of ~2).
    for it in items:
        t = str(it.get("text", "")).strip()
        if not t:
            continue
        try:
            # Fall back to the CLI --voice/--ref when an item doesn't carry its own. Without this
            # the batch path IGNORED --voice completely and every line came out in the default
            # preset, so a recap was narrated by "Thái Sơn" no matter what the channel had picked.
            synth_to(t, it["out"], voice=it.get("voice") or a.voice, ref=it.get("ref") or a.ref)
            print("ok", it["out"])
        except Exception as e:  # one bad line must not abort the whole batch
            print("skip", it.get("out"), str(e)[:80], file=sys.stderr)
    sys.exit(0)

if not a.text_file or not a.out:
    print("need --text-file+--out or --batch or --serve", file=sys.stderr); sys.exit(2)
with open(a.text_file, encoding="utf-8") as f:
    text = f.read().strip()
if not text:
    print("empty text", file=sys.stderr); sys.exit(2)
synth_to(text, a.out, voice=a.voice, ref=a.ref)
print("ok", a.out)
