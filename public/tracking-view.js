import { esc, badge, toast } from './shared.js';
import { repairProgressMarkup } from './repair-progress.js';
import { uiIcon } from './ui-icons.js';

const photoIcon = uiIcon('image', 28);
const zoom = uiIcon('zoom', 18);
const copy = uiIcon('copy', 18);
const share = uiIcon('share', 18);

function photoMarkup(r, id, phase) {
  const before = phase === 'before';
  const label = before ? 'ก่อนซ่อม' : 'หลังซ่อม';
  const available = before ? r.hasBefore : r.hasAfter;
  return `<figure class="tracking-photo"><div class="tracking-photo-slot">${available
    ? `<a href="/media/${id}/${phase}" aria-label="ดูรูป${label}เสา ${esc(r.pole)} ขนาดเต็ม"><img src="/media/${id}/${phase}" alt="รูป${label}เสา ${esc(r.pole)}" width="400" height="400" loading="lazy"><span class="tracking-zoom">${zoom}</span></a>`
    : `<div class="tracking-no-photo">${photoIcon}<span>ยังไม่มีรูป${label}</span></div>`}</div><figcaption>${label}${available ? ' · แตะเพื่อดูรูปเต็ม' : ''}</figcaption></figure>`;
}

export function trackingDetailMarkup(r, id) {
  return `<div class="tracking-layout">
    <article class="tracking-card" aria-label="รายละเอียดเรื่องแจ้ง">
      <div class="tracking-summary">
        <div class="tracking-pole"><h2>เสา ${esc(r.pole)}</h2>${badge(r.status)}</div>
        <p class="tracking-reference">เลขเรื่อง <span class="number">${esc(id)}</span></p>
        <dl class="tracking-facts"><div><dt>อาการที่แจ้ง</dt><dd>${esc(r.symptom)}</dd></div><div><dt>บันทึกงาน</dt><dd>${r.note ? esc(r.note) : 'ยังไม่มีบันทึกงาน'}</dd></div><div><dt>สาเหตุ</dt><dd>${r.cause ? `${esc(r.cause)}${r.causeDetail ? ` · ${esc(r.causeDetail)}` : ''}` : 'ยังไม่ระบุสาเหตุ'}</dd></div></dl>
      </div>
      <section class="tracking-photos" aria-labelledby="tracking-photos-title"><div class="tracking-photo-heading"><h2 id="tracking-photos-title">ภาพการซ่อม</h2><span>ภาพย่อ 1:1</span></div><div class="tracking-photo-pair">${photoMarkup(r, id, 'before')}${photoMarkup(r, id, 'after')}</div></section>
      <div class="tracking-actions"><button class="button outline" id="tracking-copy-reference" type="button">${copy}คัดลอกเลขอ้างอิง</button><button class="button outline" id="tracking-share" type="button">${share}แชร์ลิงก์</button></div>
    </article>
    <aside class="tracking-progress repair-progress" aria-labelledby="tracking-progress-title">${repairProgressMarkup(r, 'tracking-progress-title')}</aside>
  </div>`;
}

export function wireTrackingDetail(target, report, id) {
  target.querySelector('#tracking-copy-reference').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(id); toast('คัดลอกเลขอ้างอิงแล้ว'); }
    catch { toast('คัดลอกไม่ได้ กรุณาเลือกเลขเรื่องด้านบน'); }
  });
  target.querySelector('#tracking-share').addEventListener('click', async () => {
    const url = `${location.origin}/track?id=${id}`;
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: `ติดตามเรื่องแจ้งเสา ${report.pole} · LightFix`, url }); }
      catch (error) { if (error.name !== 'AbortError') toast('แชร์ไม่ได้ กรุณาคัดลอกลิงก์จากแถบที่อยู่'); }
    } else {
      try { await navigator.clipboard.writeText(url); toast('คัดลอกลิงก์ให้แล้ว พร้อมนำไปแชร์'); }
      catch { toast('คัดลอกลิงก์ไม่ได้ กรุณาคัดลอกจากแถบที่อยู่'); }
    }
  });
  target.querySelectorAll('.tracking-photo img').forEach(img => img.addEventListener('error', () => {
    const link = img.closest('a');
    const message = document.createElement('span');
    message.className = 'tracking-photo-error';
    message.textContent = 'โหลดภาพย่อไม่ได้ · แตะเพื่อเปิดรูปเต็ม';
    img.hidden = true; link.append(message);
  }, { once: true }));
}
