import { date, esc, mapLocationMarkup } from './shared.js';
import { uiIcon } from './ui-icons.js';

const contactLabel = type => ({ phone: 'โทรศัพท์', line: 'LINE', email: 'อีเมล', name: 'ชื่อ' })[type] || 'ข้อมูลผู้แจ้ง';
const countLabel = count => `${count} เรื่องแจ้ง`;
export const reporterContact = report => {
  const followsLink = report.contactType==='name' && /ติดตามผ่านลิงก์|ไม่ขอรับการติดต่อกลับ/.test(report.contactValue || '');
  const value=esc(followsLink ? 'ติดตามผ่านลิงก์' : report.contactValue || 'ไม่ได้ระบุ');
  const contact = report.contactType==='name' && followsLink
    ? value : `${contactLabel(report.contactType)}: ${value}`;
  return report.reporterName ? `ชื่อผู้แจ้ง: ${esc(report.reporterName)} · ${contact}` : contact;
};
const hazardIcon = uiIcon('warning', 18);
const photoIcon = uiIcon('image', 18);
const reportStatusDot = report => {
  const labels = ['รอรับเรื่อง', 'กำลังซ่อม', 'ซ่อมเสร็จ', 'ยกเลิก'];
  const classes = ['wait', 'doing', 'done', 'cancel'];
  const label = labels[report.status] || 'ไม่ทราบสถานะ';
  const statusClass = classes[report.status] || 'wait';
  return `<span class="report-status-dot ${statusClass}" title="${label}" aria-hidden="true"></span><span class="visually-hidden">สถานะ: ${label}</span>`;
};
const beforePhoto = report => report.hasBefore
  ? `<a class="overview-photo-link" href="/media/${encodeURIComponent(report.id)}/before" aria-label="ดูรูปก่อนซ่อมของเรื่อง ${esc(report.symptom || 'ไม่ระบุอาการ')}">${photoIcon} ดูรูปก่อนซ่อม</a>`
  : `<span class="overview-photo-missing">${photoIcon} ไม่มีรูปก่อนซ่อม</span>`;

// Turn this back on when cancellation controls should be available to staff again.
const SHOW_CANCEL_CONTROLS = false;
export function cancelWorkButton(pole, report) {
  if (!SHOW_CANCEL_CONTROLS) return '';
  const title = report ? 'ยกเลิกเรื่องนี้' : 'ยกเลิกทุกเรื่องที่ยังเปิดของเสานี้';
  const label = report ? `${title}: ${report.symptom} แจ้งเมื่อ ${date(report.at)}` : `${title} ${pole}`;
  return `<button type="button" class="button danger queue-cancel-report" data-cancel-pole="${esc(pole)}"${report ? ` data-cancel-report="${esc(report.id)}"` : ''} aria-label="${esc(label)}" title="${title}">${uiIcon('trash',20)}</button>`;
}

export function overviewCard(group, { active = false, viewerId = '', viewerName = '' } = {}) {
  const reports = group.reports;
  const owner = group.assignedName || (group.assignedId === viewerId ? viewerName : group.assignedId ? 'มอบหมายแล้ว' : 'ยังไม่มอบหมาย');
  const dangerousSymptom = reports.find(report => /สายไฟ|เสาหรือโคมชำรุด/.test(report.symptom))?.symptom;
  const status = active ? 'กำลังซ่อม' : 'รอรับเรื่อง';
  const rows = reports.map(report => `<li class="overview-report-row">
    <div class="overview-report-copy">
      <h3>${esc(report.symptom || 'ไม่ระบุอาการ')}&nbsp;${reportStatusDot(report)}</h3>
      <p class="overview-report-time">แจ้งเมื่อ ${date(report.at)}</p>
      <p class="overview-report-meta"><span>${reporterContact(report)}</span>${beforePhoto(report)}</p>
    </div>
    ${cancelWorkButton(group.pole, report)}
  </li>`).join('');
  const viewWork = `<button type="button" class="button outline" data-open-pole="${esc(group.pole)}">ดูงานของเสานี้</button>`;

  return `<article class="panel overview-card" data-work-pole="${esc(group.pole)}">
    <div class="overview-card-head"><div><h3 class="number">${esc(group.pole)}</h3><p class="muted">${esc(group.location || 'ยังไม่ระบุตำแหน่ง')}</p>${mapLocationMarkup(group.pole,[],group.location,group)}</div><span class="overview-status ${active ? 'doing' : 'waiting'}">${status} · ${countLabel(reports.length)}</span></div>
    ${group.urgent ? `<p class="overview-hazard">${hazardIcon}<span>เสี่ยงอันตราย: ${esc(dangerousSymptom || 'ตรวจสอบอาการก่อนเริ่มงาน')}</span></p>` : ''}
    <details class="staff-card-details"><summary>ดูรูปและรายละเอียด ${reports.length} เรื่อง</summary>
    <div class="overview-card-meta"><p>ผู้รับผิดชอบ: ${esc(owner)}</p>${group.dueAt ? `<p class="${group.dueAt < Date.now() ? 'overdue' : ''}">${group.dueAt < Date.now() ? 'เกินกำหนด' : 'กำหนดเสร็จ'} ${date(group.dueAt)}</p>` : ''}</div>
    <ul class="overview-report-list" aria-label="เรื่องแจ้งของเสา ${esc(group.pole)}">${rows}</ul>
    <div class="overview-card-actions">${viewWork}${cancelWorkButton(group.pole)}</div>
    </details>
  </article>`;
}

