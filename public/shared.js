import { reveal, settle, installMotion } from './motion.js';
import { uiIcon } from './ui-icons.js';
export { reveal, settle };
export const $ = selector => document.querySelector(selector);
export const control = (form, name) => form.elements.namedItem(name);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const date = value => value ? new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(Number(value)) : 'ยังไม่ระบุ';
export function mapLocationMarkup(pole, poles = [], fallbackLocation = '', coordinates = null) {
  const record = coordinates || poles.find(item => item.pole === pole);
  const hasCoordinates = record?.lat !== null && record?.lat !== undefined && record?.lng !== null && record?.lng !== undefined
    && Number.isFinite(Number(record.lat)) && Number.isFinite(Number(record.lng))
    && Math.abs(Number(record.lat)) <= 90 && Math.abs(Number(record.lng)) <= 180;
  const query = hasCoordinates ? `${record.lat},${record.lng}` : String(fallbackLocation || '').trim();
  if (!query) return '';
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  return `<a class="button outline small location-map-link" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="ดูตำแหน่งเสา ${esc(pole)} บน Google Maps">${uiIcon('location',16)}ดูตำแหน่ง</a>`;
}
export const icon = `<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 31.5c0-3.1-1.4-4.5-3-6.6a11.5 11.5 0 1 1 19 0c-1.6 2.1-3 3.5-3 6.6H17.5Z"/><path d="M18 36h12M20 40h8M24 3v3M8.5 9.5l2.2 2.2M39.5 9.5l-2.2 2.2M4 23h3M44 23h-3"/></g></svg>`;
const logoMark = `<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M24 5C15.7 5 9 11.4 9 19.4c0 5.2 2.6 8.3 6.1 11.7 2.3 2.2 2.9 4 2.9 6.9h12c0-2.9.6-4.7 2.9-6.9 3.5-3.4 6.1-6.5 6.1-11.7C39 11.4 32.3 5 24 5Z"/><path d="M20 42h8M22 46h4"/></g><path fill="currentColor" d="m25 11-7 12h6l-1 10 8-14h-6l1-8Z"/></svg>`;
export const badge = status => `<span class="badge ${['wait','doing','done','cancel'][status] || 'wait'}">${['รอรับเรื่อง','กำลังซ่อม','ซ่อมเสร็จ','ยกเลิก'][status] || 'รอรับเรื่อง'}</span>`;
export function skeleton(kind = 'card', label = 'กำลังโหลดข้อมูล') {
  const rows = kind === 'contacts' ? 3 : kind === 'list' ? 3 : kind === 'chat' ? 2 : 1;
  const shape = kind === 'contacts'
    ? '<span class="skeleton-avatar"></span><span class="skeleton-copy"><span class="skeleton-line skeleton-medium"></span><span class="skeleton-line skeleton-short"></span></span>'
    : kind === 'chat'
      ? '<span class="skeleton-line skeleton-short"></span><span class="skeleton-line skeleton-medium"></span>'
      : '<span class="skeleton-line skeleton-medium"></span><span class="skeleton-line skeleton-wide"></span><span class="skeleton-line skeleton-short"></span>';
  return `<div class="skeleton skeleton-${kind}" role="status"><span class="visually-hidden">${esc(label)}</span><div class="skeleton-items" aria-hidden="true">${Array.from({length: rows}, () => `<div class="skeleton-item">${shape}</div>`).join('')}</div></div>`;
}

export async function api(path, options = {}) {
  let response;
  try { response = await fetch(path, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers } }); }
  catch { throw new Error('เชื่อมต่อไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง'); }
  let result;
  try { result = await response.json(); } catch { throw new Error('ระบบตอบกลับไม่ถูกต้อง กรุณาลองใหม่'); }
  if (!response.ok || !result.ok) { const error = new Error(result.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่'); error.code = result.error; throw error; }
  return result.data;
}
export const post = (path, data = {}) => api(path, { method: 'POST', body: JSON.stringify(data) });

export function enhancePasswordFields(root) {
  root.querySelectorAll('input[type="password"]').forEach(input => {
    if (input.closest('.password-control')) return;
    const wrap = document.createElement('div');
    wrap.className = 'password-control';
    input.before(wrap); wrap.append(input);
    const toggle = document.createElement('button');
    toggle.type = 'button'; toggle.className = 'password-toggle';
    toggle.setAttribute('aria-controls', input.id);
    const update = () => {
      const visible = input.type === 'text';
      toggle.setAttribute('aria-label', visible ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน');
      toggle.setAttribute('aria-pressed', String(visible));
      toggle.innerHTML = uiIcon(visible ? 'eyeOff' : 'eye', 22);
    };
    toggle.addEventListener('click', () => { input.type = input.type === 'password' ? 'text' : 'password'; update(); });
    update(); wrap.append(toggle);
  });
}

let toastTimer;
let headerScrollListener;
let photoViewer;
let photoViewerInstalled = false;
function showPhotoViewer(link, url) {
  if (!photoViewer) {
    photoViewer = document.createElement('dialog');
    photoViewer.className = 'dialog photo-viewer-dialog';
    photoViewer.setAttribute('aria-label', 'ดูรูปก่อนซ่อมหรือหลังซ่อม');
    photoViewer.innerHTML = `<div class="photo-viewer-frame"><button type="button" class="photo-viewer-close" aria-label="ปิดรูป">×</button><img class="photo-viewer-image" alt=""></div>`;
    photoViewer.addEventListener('click', event => { if (event.target === photoViewer) photoViewer.close(); });
    photoViewer.querySelector('.photo-viewer-close').addEventListener('click', () => photoViewer.close());
    photoViewer.addEventListener('close', () => { photoViewer.querySelector('img').removeAttribute('src'); });
    document.body.append(photoViewer);
  }
  const image = photoViewer.querySelector('img');
  image.src = url.pathname;
  image.alt = link.querySelector('img')?.alt || link.getAttribute('aria-label') || link.textContent.trim() || 'รูปการซ่อม';
  if (!photoViewer.open) photoViewer.showModal();
}
export function installPhotoViewer() {
  if (photoViewerInstalled) return;
  photoViewerInstalled = true;
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !/^\/media\/[^/]+\/(before|after)$/.test(url.pathname)) return;
    event.preventDefault();
    showPhotoViewer(link, url);
  });
}
export function toast(message) {
  const target = $('#toast');
  target.textContent = message;
  target.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => target.classList.remove('show'), 5000);
}

export function shell(content, current = '') {
  installMotion();
  installPhotoViewer();
  const staff = current === 'admin' || current === 'technician';
  document.body.dataset.area = staff ? 'staff' : 'public';
  $('#app').innerHTML = `<header class="site-header"><div class="shell">
    <a class="brand" href="/" aria-label="LightFix หน้าแรก">${logoMark}</a>
    <a class="site-name" href="/" aria-label="LightFix หน้าแรก">light<span>fix</span></a>
    <nav class="header-shortcuts" aria-label="ทางลัด"><a href="/board" ${current === 'board' ? 'aria-current="page"' : ''}>งานซ่อมในชุมชน</a><a href="/track" ${current === 'track' ? 'aria-current="page"' : ''}>เรื่องที่ฉันแจ้ง</a></nav>
    <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav" aria-label="เปิดเมนู">เมนู</button>
    <nav id="site-nav" class="site-nav" aria-label="เมนูหลัก">
      <a href="/" ${current === 'report' ? 'aria-current="page"' : ''}>แจ้งไฟเสีย</a>
      <a class="mobile-shortcut" href="/board" ${current === 'board' ? 'aria-current="page"' : ''}>งานซ่อมในชุมชน</a>
      <a class="mobile-shortcut" href="/track" ${current === 'track' ? 'aria-current="page"' : ''}>เรื่องที่ฉันแจ้ง</a>
      <a href="/technician" ${current === 'technician' ? 'aria-current="page"' : ''}>ช่างไฟฟ้า</a>
      <a class="nav-cta" href="/admin" ${current === 'admin' ? 'aria-current="page"' : ''}>เจ้าหน้าที่</a>
    </nav></div></header><main id="main">${content}</main>
    <footer class="site-footer"><div class="shell"><span>LightFix · แจ้งไฟถนนเสีย ติดตามงานซ่อม</span><span><a href="/board">ดูงานซ่อมในชุมชน</a><a href="/technician">พื้นที่ช่างไฟฟ้า</a></span></div></footer>`;
  if (headerScrollListener) window.removeEventListener('scroll', headerScrollListener);
  const header = $('.site-header');
  headerScrollListener = () => header.classList.toggle('is-scrolled', window.scrollY > 24);
  window.addEventListener('scroll', headerScrollListener, { passive:true });
  headerScrollListener();
  $('.menu-toggle')?.addEventListener('click', event => {
    const open = $('#site-nav').classList.toggle('open');
    header.classList.toggle('menu-open', open);
    event.currentTarget.setAttribute('aria-expanded', String(open));
    event.currentTarget.setAttribute('aria-label', open ? 'ปิดเมนู' : 'เปิดเมนู');
  });
}
export function showError(target, error) {
  target.innerHTML = `<div class="error-box" role="alert">${esc(error.message || error)} <button type="button" class="button small outline">ลองใหม่</button></div>`;
  target.querySelector('button')?.addEventListener('click', () => location.reload());
}
export const MAX_REPAIR_PHOTO_MB = 6;
const MAX_COMPRESSED_PHOTO_BYTES = 1_500_000;

function encodedPhotoBytes(data) {
  const encodedLength = data.length - data.indexOf(',') - 1;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return encodedLength * 3 / 4 - padding;
}

export function repairPhotoSize(data) {
  const bytes = encodedPhotoBytes(data);
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

export async function photoData(file) {
  if (!file) return '';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('เปิดรูปนี้ไม่ได้ กรุณาเลือกรูป JPG, PNG หรือ WebP');
  if (file.size > MAX_REPAIR_PHOTO_MB * 1_000_000) {
    throw new Error(`รูปใหญ่เกิน ${MAX_REPAIR_PHOTO_MB} MB กรุณาเลือกรูปที่เล็กลงหรือถ่ายใหม่`);
  }
  const source = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = source; await image.decode();
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [.85, .7, .5]) {
      const result = canvas.toDataURL('image/jpeg', quality);
      if (result.startsWith('data:image/jpeg;base64,') && encodedPhotoBytes(result) <= MAX_COMPRESSED_PHOTO_BYTES) return result;
    }
    throw new Error('ย่อรูปไม่สำเร็จ กรุณาถ่ายใหม่หรือเลือกรูปอื่น');
  } catch (error) { throw new Error(error.message?.includes('กรุณา') ? error.message : 'อ่านรูปไม่ได้ กรุณาถ่ายใหม่หรือเลือกรูปอื่น'); }
  finally { URL.revokeObjectURL(source); }
}
