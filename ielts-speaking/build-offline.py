"""Gộp app thành một file HTML để lưu vào điện thoại: python3 build-offline.py"""
from pathlib import Path
import re
d=Path(__file__).parent;R=lambda n:(d/n).read_text('utf-8')
h=R('index.html')
def r(a,b):
    global h
    assert h.count(a)==1,(h.count(a),a);h=h.replace(a,b)
r('<link rel="stylesheet" href="app.css">','<meta name="theme-color" content="#b3123f"><style>'+R('app.css')+'</style>')
h=re.sub(r'<meta name="claude:search"[^>]*>\n','',h)
r('<a href="#tien-bo">Tiến bộ</a>','')
r('>Bắt đầu nói<','>Nói chuyện với Claude<')
# phần cần Claude trực tiếp
r('<b>Soạn bài mới từ tin tuần này</b>','<b>Muốn bài từ tin mới?</b><p>Bản lưu trên máy không tự tìm tin. Mở bản trên claude.ai rồi vào mục Tin tức.</p><p><a href="https://claude.ai/artifact/KfgimwLBqD47HohcPSBSLr" style="color:#a00f37">Mở bản trên claude.ai</a></p><div hidden>')
r('<p id="nMsg" aria-live="polite" style="margin:10px 0 0"></p></div>','<p id="nMsg"></p></div></div>')
r('<label>Giọng đọc','<label hidden>Giọng đọc');r('<label>Khi mình ngừng nói','<label hidden>Khi mình ngừng nói')
r('<h1>Hôm nay mình nói gì?</h1>','<h1>Hôm nay mình nói gì?</h1><p>Chọn chủ đề, app sẽ soạn sẵn lời nhắc để mở trong app Claude. Ở đó bật chế độ thoại để nói chuyện bằng giọng.</p>')
r('Đọc ví dụ, rồi','Đọc ví dụ, rồi') if 'Đọc ví dụ, rồi' in h else None
r('<script src="topics.js"></script>','''<dialog id="ho" aria-label="Mở trong Claude"><h2>Tiếp tục trong app Claude</h2><ol><li>Bấm Chép lời nhắc.</li><li>Mở Claude. Nếu ô chat còn trống thì dán vào, rồi gửi.</li><li>Muốn nói bằng giọng, bấm nút chế độ thoại trong Claude.</li></ol><textarea id="hoT" readonly rows="5" aria-label="Lời nhắc"></textarea><p id="hoM" aria-live="polite" style="margin-top:8px"></p><div class="row"><button class="go" id="hoC">Chép lời nhắc</button><a id="hoG" target="_blank" rel="noopener">Mở Claude</a><button id="hoX">Đóng</button></div></dialog>
<script>window.OFFLINE=true</script><script src="topics.js"></script>''')
for f in('topics.js','news.js','app.js'):
    t=R(f);assert '</script' not in t;r(f'<script src="{f}"></script>','<script>'+t+'</script>')
(d/'IELTS-dien-thoai.html').write_text(h,'utf-8')
