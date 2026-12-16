/**
 * User site cho Python nhúng của Windows.
 *
 * Bản embeddable có tệp `python311._pth`. Theo CPython 3.11 (Modules/getpath.py, "SET pythonpath FROM _PTH FILE"),
 * cứ có `._pth` là trình thông dịch chạy `isolated = 1, use_environment = 0`: user site bị tắt, PYTHONUSERBASE bị lờ
 * đi — kể cả khi đã bật dòng `import site`. Mà app đặt mọi gói cài thêm (`pip --user`: cập nhật yt-dlp, gói giọng
 * VieNeu E3/ADR 0100) vào PYTHONUSERBASE trong thư mục dữ liệu. pip vẫn cài được vào đó, nhưng Python không thấy
 * — trên Windows gói giọng và bản cập nhật yt-dlp không bao giờ được nạp.
 *
 * `site.main()` vẫn chạy `sitecustomize` khi isolated, và `site._getuserbase()` đọc thẳng `os.environ`. Nên một
 * `sitecustomize.py` cạnh python.exe (thư mục `.` có trong `._pth`) bật lại đúng phần app cần: khi PYTHONUSERBASE
 * được đặt, user site vào sys.path TRƯỚC site-packages đi kèm (bản vừa cập nhật thắng bản đóng gói, như mac/Linux),
 * kèm các tệp .pth của nó. Không có PYTHONUSERBASE thì không làm gì.
 */
import fs from 'node:fs'
import path from 'node:path'

export const USER_SITE_CUSTOMIZE = `# SpiderAI Studio — xem scripts/python-user-site.mjs. ._pth làm Python chạy isolated (user site tắt);
# bật lại user site khi app đặt PYTHONUSERBASE, đứng trước site-packages đi kèm.
import os, site, sys
if os.environ.get('PYTHONUSERBASE'):
    site.ENABLE_USER_SITE = True
    _p = site.getusersitepackages()
    if os.path.isdir(_p) and _p not in sys.path:
        _at = next((i for i, x in enumerate(sys.path) if os.path.basename(x.rstrip('/\\\\')).lower() == 'site-packages'), len(sys.path))
        _before = list(sys.path)
        site.addsitedir(_p)
        _added = [x for x in sys.path if x not in _before]
        sys.path[:] = _before[:_at] + _added + _before[_at:]
`

/** Ghi sitecustomize.py cạnh trình thông dịch (thư mục có `._pth`). */
export function writeUserSiteCustomize(dir) {
  fs.writeFileSync(path.join(dir, 'sitecustomize.py'), USER_SITE_CUSTOMIZE)
}
