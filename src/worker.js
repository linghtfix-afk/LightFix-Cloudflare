import { chatRoute } from './chat.js';
import { receiveLineWebhook, lineStatus, selectLineGroup, pushLineText, notifyLineNewReport } from './line.js';
import { normalizePoleInput } from '../public/pole-numbers.js';
import {mfaSetup,mfaEnable,mfaVerify} from './mfa.js';
import { sendLoginCode } from './gmail-mailer.js';
const COOKIE = 'lf_session';
const DEVICE_COOKIE = 'lf_login_device';
const LOGIN_FAILURE_LIMIT = 9;
const LOGIN_LOCK_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 8 * 60 * 60 * 1000;
const PASSWORD_ITERATIONS = 100000;
const MAX_PHOTO_BYTES = 1_500_000;
const CAUSES = ['หลอดไฟหมดอายุ', 'ชุดควบคุม/ไดรเวอร์ชำรุด', 'สายไฟ/จุดต่อชำรุด', 'น้ำเข้า/ความชื้น', 'ไฟฟ้ากระชาก', 'อุบัติเหตุ/แรงกระแทก', 'ยังไม่ทราบสาเหตุ', 'อื่น ๆ'];
const textEncoder = new TextEncoder();

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const clean = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const now = () => Date.now();
const id = () => crypto.randomUUID().replaceAll('-', '');
const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha256 = async value => hex(await crypto.subtle.digest('SHA-256', textEncoder.encode(value)));
const bytesToBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const base64ToBytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

async function passwordHash(password, salt, iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: base64ToBytes(salt), iterations }, key, 256));
}

function equalHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', ...headers }
});
async function asset(request, env) {
  const response = await env.ASSETS.fetch(request);
  const headers = new Headers(response.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
const ok = (data, status = 200, headers = {}) => json({ ok: true, data }, status, headers);
const fail = e => json({ ok: false, error: typeof e.code === 'string' ? e.code : 'INTERNAL', message: e.status ? e.message : 'เกิดข้อผิดพลาด กรุณาลองใหม่' }, e.status || 500);
const one = async (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const run = async (db, sql, ...args) => db.prepare(sql).bind(...args).run();

async function body(request) {
  if (Number(request.headers.get('content-length') || 0) > 2_300_000) throw new HttpError(413, 'TOO_LARGE', 'ข้อมูลมีขนาดใหญ่เกินไป');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'INVALID_JSON', 'ข้อมูลที่ส่งมาไม่ถูกต้อง');
  const chunks = []; let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 2_300_000) { await reader.cancel(); throw new HttpError(413, 'TOO_LARGE', 'ข้อมูลมีขนาดใหญ่เกินไป'); }
    chunks.push(value);
  }
  let data;
  try { data = JSON.parse(await new Response(new Blob(chunks)).text()); } catch { throw new HttpError(400, 'INVALID_JSON', 'ข้อมูลที่ส่งมาไม่ถูกต้อง'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'INVALID_JSON', 'ข้อมูลที่ส่งมาไม่ถูกต้อง');
  return data;
}

function assertOrigin(request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, 'BAD_ORIGIN', 'คำขอจากเว็บไซต์อื่นไม่ได้รับอนุญาต');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) throw new HttpError(403, 'BAD_ORIGIN', 'คำขอจากเว็บไซต์อื่นไม่ได้รับอนุญาต');
}

function cookieValue(request, name) {
  const prefix = name + '=';
  return (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(prefix))?.slice(prefix.length) || '';
}
function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

const b64url=value=>btoa(String.fromCharCode(...new TextEncoder().encode(value))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const b64urlBytes=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const fromB64url=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(value.length/4)*4,'=')),c=>c.charCodeAt(0));
async function gmailTokenKey(env){if(!env.GMAIL_TOKEN_KEY)throw new HttpError(503,'GMAIL_NOT_CONFIGURED','ยังไม่ได้ตั้งค่าคีย์เข้ารหัส Gmail');const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.GMAIL_TOKEN_KEY));return crypto.subtle.importKey('raw',digest,'AES-GCM',false,['encrypt','decrypt']);}
async function readGmailRefreshToken(env){const row=await one(env.DB,'SELECT ciphertext,iv FROM gmail_oauth_tokens WHERE id=1');if(!row)return '';try{return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromB64url(row.iv)},await gmailTokenKey(env),fromB64url(row.ciphertext)));}catch{throw new HttpError(503,'GMAIL_TOKEN_INVALID','อ่านค่าการเชื่อม Gmail ไม่ได้ กรุณาเชื่อมบัญชีใหม่');}}
async function saveGmailRefreshToken(env,token,username){const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},await gmailTokenKey(env),new TextEncoder().encode(token));await run(env.DB,'INSERT INTO gmail_oauth_tokens(id,ciphertext,iv,connected_by,connected_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext,iv=excluded.iv,connected_by=excluded.connected_by,connected_at=excluded.connected_at',b64urlBytes(cipher),b64urlBytes(iv),username,now());}

async function actor(request, env, admin = false, allowPasswordChange = false, allowMfa = false, allowMfaEnrollment = false) {
  const token = cookieValue(request, COOKIE);
  if (!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(401, 'LOGIN_REQUIRED', 'กรุณาเข้าสู่ระบบ');
  const user = await one(env.DB, `SELECT u.id,u.username,u.display_name,u.role,u.active,u.must_change_password,s.expires_at,s.mfa_verified,
    COALESCE((SELECT enabled FROM mfa_accounts WHERE user_id=u.id),0) AS mfa_enabled
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`, await sha256(token));
  if (!user || !user.active || user.expires_at < now()) throw new HttpError(401, 'LOGIN_REQUIRED', 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  if (user.mfa_enabled && !user.mfa_verified && !allowMfa) throw new HttpError(403,'MFA_REQUIRED','กรอกรหัสยืนยันจากแอป Authenticator');
  if (env.MFA_ENFORCE === 'true' && !user.mfa_enabled && !user.mfa_verified && !allowMfaEnrollment && !user.must_change_password) throw new HttpError(403,'MFA_SETUP_REQUIRED','ตั้งค่า Authenticator ก่อนใช้งาน');
  if (user.must_change_password && !allowPasswordChange) throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'กรุณาตั้งรหัสผ่านใหม่ก่อนใช้งาน');
  if (admin && user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์ผู้ดูแล');
  return user;
}

async function audit(db, actorName, action, entityId, detail='') {
  try { await run(db, 'INSERT INTO audit(id,at,actor,action,entity_id,detail) VALUES(?,?,?,?,?,?)', id(), now(), clean(actorName,80), clean(action,80), clean(entityId,100),clean(detail,500)); }
  catch (error) { console.error('AUDIT_WRITE_FAILED', action, error?.message); }
}

async function discardUnreferencedPhotos(env, keys) {
  for (const key of keys) {
    try {
      // A write can commit even when its response is lost. Retain objects if reconciliation fails.
      const reference = await one(env.DB, 'SELECT id FROM reports WHERE before_photo_key=? UNION ALL SELECT id FROM jobs WHERE after_photo_key=? LIMIT 1', key, key);
      if (!reference) await env.PHOTOS.delete(key);
    } catch { /* Retaining an orphan is safer than deleting committed evidence. */ }
  }
}

async function commitWork(env, user, pole, revision, statements) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new HttpError(409, 'WORK_CHANGED', 'กรุณาโหลดข้อมูลงานล่าสุดก่อนทำรายการ');
  const operation = id();
  try {
    const results = await env.DB.batch([
      env.DB.prepare('INSERT INTO work_mutation_checks(operation_id,valid) VALUES(?,COALESCE((SELECT revision=? FROM pole_work_state WHERE pole=?),0))').bind(operation, revision, pole),
      env.DB.prepare('UPDATE pole_work_state SET revision=revision+1,updated_at=?,updated_by=? WHERE pole=?').bind(now(), user.username, pole),
      ...statements,
      env.DB.prepare('DELETE FROM work_mutation_checks WHERE operation_id=?').bind(operation)
    ]);
    return results.slice(2, -1);
  } catch (error) {
    if (!String(error.message).includes('work_revision_match')) throw error;
    const current = await one(env.DB, 'SELECT updated_by FROM pole_work_state WHERE pole=?', pole);
    throw new HttpError(409, 'WORK_CHANGED', `งานนี้มีการเปลี่ยนแปลง${current?.updated_by ? `โดย ${current.updated_by}` : ''} กรุณาโหลดข้อมูลล่าสุดแล้วตรวจรายการอีกครั้ง`);
  }
}

function contact(type, value) {
  if (type === 'none') return 'ติดตามผ่านลิงก์ (ไม่ขอรับการติดต่อกลับ)';
  const v = clean(value, 150);
  if (!v) throw new HttpError(400, 'CONTACT_REQUIRED', 'กรอกข้อมูลผู้แจ้ง');
  if (type === 'phone' && !/^[+\d][\d\s()-]{7,19}$/.test(v)) throw new HttpError(400, 'CONTACT_INVALID', 'ตรวจสอบเบอร์โทรศัพท์');
  if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, 'CONTACT_INVALID', 'ตรวจสอบอีเมล');
  if (type === 'line' && v.length < 2) throw new HttpError(400, 'CONTACT_INVALID', 'ตรวจสอบ LINE ID');
  if (type === 'name' && v.length < 2) throw new HttpError(400, 'CONTACT_INVALID', 'กรอกชื่ออย่างน้อย 2 ตัวอักษร');
  if (!['name', 'phone', 'email', 'line'].includes(type)) throw new HttpError(400, 'CONTACT_INVALID', 'เลือกประเภทข้อมูลผู้แจ้ง');
  return v;
}

function poleNumber(value) {
  const pole = clean(value, 20).toUpperCase();
  if (!/^T\d{4}$/.test(pole)) throw new HttpError(400, 'INVALID_POLE', 'หมายเลขเสาต้องมีรูปแบบ T0001');
  return pole;
}

function decodePhoto(value) {
  if (!value) return null;
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new HttpError(400, 'PHOTO_INVALID', 'รูปต้องเป็น JPG หรือ PNG');
  if (match[2].length > Math.ceil(MAX_PHOTO_BYTES * 4 / 3) + 4) throw new HttpError(413, 'PHOTO_TOO_LARGE', 'รูปใหญ่เกิน 1.5 MB');
  let bytes;
  try { bytes = base64ToBytes(match[2]); }
  catch { throw new HttpError(400, 'PHOTO_INVALID', 'ข้อมูลรูปไม่ถูกต้อง'); }
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'PHOTO_TOO_LARGE', 'รูปใหญ่เกิน 1.5 MB');
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if ((match[1] === 'jpeg' && !jpeg) || (match[1] === 'png' && !png)) throw new HttpError(400, 'PHOTO_INVALID', 'ไฟล์รูปไม่ตรงกับชนิดที่ระบุ');
  return { bytes, type: `image/${match[1]}`, ext: match[1] === 'jpeg' ? 'jpg' : 'png' };
}

async function throttle(request, env, scope, limit, windowMs) {
  const host = new URL(request.url).hostname;
  const salt = clean(env.RATE_SALT, 150);
  if (!salt && host !== 'localhost' && host !== '127.0.0.1') throw new HttpError(503, 'RATE_NOT_CONFIGURED', 'ระบบรับข้อมูลยังไม่พร้อม');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const key = await sha256(`${salt || 'local'}:${scope}:${ip}`);
  const time = now();
  const row = await one(env.DB, `INSERT INTO rate_limits(key,hits,resets_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN resets_at<? THEN 1 ELSE hits+1 END,
    resets_at=CASE WHEN resets_at<? THEN excluded.resets_at ELSE resets_at END
    RETURNING hits`, key, time + windowMs, time, time);
  if (row.hits > limit) throw new HttpError(429, 'SLOW_DOWN', 'ส่งบ่อยเกินไป กรุณาลองใหม่ภายหลัง');
}

function publicReport(r) {
  return {
    id: r.id, pole: r.pole, symptom: r.symptom, status: r.status, at: r.created_at,
    startedAt: r.started_at || null, doneAt: r.status === 3 ? null : r.completed_at || null,
    note: r.status === 3 ? r.public_note || '' : r.job_note || r.public_note || '',
    hasBefore: r.status !== 3 && !!r.before_photo_key && !r.hide_before, hasAfter: r.status !== 3 && !!r.after_photo_key && !r.hide_after,
    cause: r.status === 3 ? '' : r.cause || '', causeDetail: r.status === 3 ? '' : r.cause_detail || ''
  };
}
const PUBLIC_REPORT_SQL = `SELECT r.*,j.started_at,j.completed_at,j.after_photo_key,j.public_note AS job_note,j.cause,j.cause_detail,
  COALESCE(pp.hide_before,0) AS hide_before,COALESCE(pp.hide_after,0) AS hide_after
  FROM reports r LEFT JOIN jobs j ON j.id=r.job_id LEFT JOIN photo_privacy pp ON pp.report_id=r.id`;

async function health(env) {
  await one(env.DB, 'SELECT 1 AS ready');
  return { version: '4.0.0', ready: true };
}

async function checkPole(env, value) {
  const pole = poleNumber(value);
  const row = await one(env.DB, 'SELECT pole,location FROM poles WHERE pole=? AND active=1', pole);
  return { found: !!row, location: row?.location || '' };
}

async function poleHistory(env, value) {
  const pole = poleNumber(value);
  const found = await one(env.DB, 'SELECT pole,location FROM poles WHERE pole=?', pole);
  if (!found) throw new HttpError(404, 'NO_POLE', 'ไม่พบหมายเลขเสานี้');
  const jobs = await all(env.DB, `SELECT completed_at,cause,cause_detail,public_note FROM jobs
    WHERE pole=? AND status=2 ORDER BY completed_at DESC LIMIT 100`, pole);
  return { pole, location: found.location, jobs };
}

async function staffPoleDetail(request, env, value, pageValue) {
  await actor(request, env);
  const pole = poleNumber(value);
  const registry = await one(env.DB, 'SELECT * FROM poles WHERE pole=?', pole);
  if (!registry) throw new HttpError(404, 'NO_POLE', 'ไม่พบหมายเลขเสานี้');
  const page = Math.min(100000, Math.max(1, Math.trunc(Number(pageValue) || 1)));
  const offset = (page - 1) * 20;
  const [reports, repairs, symptoms, causes, jobs, complaints] = await Promise.all([
    one(env.DB, `SELECT COUNT(*) AS total,COALESCE(SUM(status=0),0) AS waiting,COALESCE(SUM(status=1),0) AS working,
      COALESCE(SUM(status=3),0) AS canceled,MIN(created_at) AS first_at,MAX(created_at) AS last_at FROM reports WHERE pole=?`, pole),
    one(env.DB, `SELECT COUNT(*) AS total,COALESCE(SUM(status=2),0) AS completed,
      COALESCE(SUM(status=1),0) AS working,MAX(CASE WHEN status=2 THEN completed_at END) AS last_completed_at,
      AVG(CASE WHEN status=2 AND completed_at>=started_at THEN completed_at-started_at END) AS average_duration_ms
      FROM jobs WHERE pole=?`, pole),
    all(env.DB, `SELECT CASE WHEN symptom LIKE 'อื่น ๆ:%' THEN 'อื่น ๆ' ELSE symptom END AS label,COUNT(*) AS count
      FROM reports WHERE pole=? AND status<>3 GROUP BY label ORDER BY count DESC,label LIMIT 5`, pole),
    all(env.DB, `SELECT cause AS label,COUNT(*) AS count FROM jobs WHERE pole=? AND status=2 AND cause<>''
      GROUP BY cause ORDER BY count DESC,cause LIMIT 5`, pole),
    all(env.DB, `SELECT j.id,j.status,j.started_at,j.completed_at,j.cause,j.cause_detail,j.public_note,
      u.display_name AS technician_name,(SELECT r.id FROM reports r WHERE r.job_id=j.id AND r.status<>3 ORDER BY r.created_at LIMIT 1) AS report_id,
      (SELECT r.id FROM reports r WHERE r.job_id=j.id AND r.status<>3 AND r.before_photo_key IS NOT NULL ORDER BY r.created_at LIMIT 1) AS before_report_id,
      CASE WHEN j.after_photo_key IS NOT NULL THEN 1 ELSE 0 END AS has_after
      FROM jobs j LEFT JOIN users u ON u.id=j.technician_id WHERE j.pole=? ORDER BY j.started_at DESC,j.id LIMIT 20 OFFSET ?`, pole, offset),
    all(env.DB, `SELECT id,symptom,status,created_at,job_id,CASE WHEN before_photo_key IS NOT NULL THEN 1 ELSE 0 END AS has_before
      FROM reports WHERE pole=? ORDER BY created_at DESC,id LIMIT 20 OFFSET ?`, pole, offset)
  ]);
  return { pole: registry, reports, repairs, symptoms, causes, jobs, complaints, page, pageSize: 20 };
}

async function createReport(env, data) {
  const pole = poleNumber(data.pole);
  const symptom = clean(data.symptom, 300);
  if (!symptom) throw new HttpError(400, 'SYMPTOM_REQUIRED', 'เลือกอาการหรืออธิบายปัญหา');
  const reporterName = typeof data.reporterName === 'string' ? clean(data.reporterName, 120) : '';
  const requestedType = clean(data.contactType, 10);
  const value = contact(requestedType, data.contactValue);
  const type = requestedType === 'none' ? 'name' : requestedType;
  const requestId = clean(data.requestId, 80);
  if (!/^[a-zA-Z0-9-]{20,80}$/.test(requestId)) throw new HttpError(400, 'INVALID_REQUEST', 'กรุณาลองส่งเรื่องใหม่');
  const prior = await one(env.DB, 'SELECT id,pole FROM reports WHERE request_id=?', requestId);
  if (prior) return { id: prior.id, pole: prior.pole, duplicate: true };
  const found = await one(env.DB, 'SELECT pole FROM poles WHERE pole=? AND active=1', pole);
  if (!found) throw new HttpError(400, 'NO_POLE', 'ไม่พบหมายเลขเสานี้ กรุณาตรวจสอบอีกครั้ง');
  const open = await one(env.DB, 'SELECT COUNT(*) AS count FROM reports WHERE pole=? AND status=0', pole);
  if (open.count >= 3) throw new HttpError(409, 'POLE_LIMIT', 'เสานี้มีเรื่องรอรับหลายรายการแล้ว กรุณาดูหน้าติดตาม');
  const photo = decodePhoto(data.photo);
  const reportId = id();
  const key = photo ? `unrepaired/${pole}/${reportId}/unrepaired-${pole}.${photo.ext}` : null;
  if (photo) await env.PHOTOS.put(key, photo.bytes, { httpMetadata: { contentType: photo.type } });
  try {
    const inserted = await env.DB.batch([
      env.DB.prepare(`INSERT INTO reports(id,pole,symptom,contact_type,contact_value,before_photo_key,status,created_at,request_id,reporter_name)
        SELECT ?,?,?,?,?,?,0,?,?,?
        WHERE (SELECT COUNT(*) FROM reports WHERE pole=? AND status=0)<3`)
        .bind(reportId,pole,symptom,type,value,key,now(),requestId,reporterName,pole),
      env.DB.prepare(`INSERT INTO pole_work_state(pole,revision,updated_at,updated_by) SELECT ?,1,?,'ผู้แจ้งเหตุ' WHERE EXISTS(SELECT 1 FROM reports WHERE id=?) ON CONFLICT(pole) DO UPDATE SET revision=revision+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).bind(pole,now(),reportId)
    ]);
    if (!inserted[0].meta.changes) throw new HttpError(409, 'POLE_LIMIT', 'เสานี้มีเรื่องรอรับหลายรายการแล้ว กรุณาดูหน้าติดตาม');
  } catch (error) {
    if (photo) await discardUnreferencedPhotos(env, [key]);
    const duplicate = await one(env.DB, 'SELECT id,pole FROM reports WHERE request_id=?', requestId);
    if (duplicate) return { id: duplicate.id, pole: duplicate.pole, duplicate: true };
    throw error;
  }
  await audit(env.DB, 'public', 'report', reportId);
  return { id: reportId, pole, duplicate: false };
}

async function board(env, query) {
  const pole = clean(query.get('pole'), 20).toUpperCase();
  const rows = await all(env.DB, `${PUBLIC_REPORT_SQL} WHERE r.status<>3 ${pole ? 'AND r.pole=?' : ''} ORDER BY r.created_at DESC LIMIT 250`, ...(pole ? [pole] : []));
  return rows.map(publicReport);
}

async function detail(env, reportId) {
  const row = await one(env.DB, `${PUBLIC_REPORT_SQL} WHERE r.id=?`, reportId);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบเรื่องแจ้งนี้');
  return publicReport(row);
}

async function media(env, reportId, kind) {
  if (!['before', 'after'].includes(kind)) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบรูป');
  const row = await one(env.DB, `${PUBLIC_REPORT_SQL} WHERE r.id=? AND r.status<>3`, reportId);
  if ((kind === 'before' && row?.hide_before) || (kind === 'after' && row?.hide_after)) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบรูป');
  const key = kind === 'before' ? row?.before_photo_key : row?.after_photo_key;
  if (!key) throw new HttpError(404, 'NOT_FOUND', 'ยังไม่มีรูป');
  const object = await env.PHOTOS.get(key);
  if (!object) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบรูป');
  return new Response(object.body, {
    headers: { 'content-type': object.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
}

async function setPhotoPrivacy(request, env, reportId, data) {
  const user = await actor(request, env, true);
  if (typeof data.hideBefore !== 'boolean' || typeof data.hideAfter !== 'boolean') throw new HttpError(400, 'INVALID_SELECTION', 'เลือกการแสดงรูปก่อนและหลังซ่อม');
  const reason = clean(data.reason, 500);
  if (!reason) throw new HttpError(400, 'NOTE_REQUIRED', 'กรอกเหตุผล');
  if (!await one(env.DB, 'SELECT id FROM reports WHERE id=?', reportId)) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบเรื่องแจ้ง');
  await run(env.DB, `INSERT INTO photo_privacy(report_id,hide_before,hide_after,reason,updated_at,updated_by) VALUES(?,?,?,?,?,?)
    ON CONFLICT(report_id) DO UPDATE SET hide_before=excluded.hide_before,hide_after=excluded.hide_after,
    reason=excluded.reason,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
    reportId,Number(data.hideBefore),Number(data.hideAfter),reason,now(),user.username);
  await audit(env.DB,user.username,'photo_privacy',reportId);
  return {hideBefore:data.hideBefore,hideAfter:data.hideAfter};
}

function loginDevice(request) {
  const token = cookieValue(request, DEVICE_COOKIE);
  return /^[a-f0-9]{32}$/.test(token) ? token : '';
}

async function loginDeviceKey(request, env) {
  const device = loginDevice(request);
  const source = device ? 'browser:' + device : 'network:' + (request.headers.get('CF-Connecting-IP') || 'local');
  return sha256(JSON.stringify([clean(env.RATE_SALT, 150), 'login-device', source]));
}

function loginLocked(until) {
  const retry = new Intl.DateTimeFormat('th-TH', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok'
  }).format(until);
  return new HttpError(429, 'LOGIN_LOCKED', `ล็อกการเข้าสู่ระบบ 24 ชั่วโมง ลองใหม่ได้หลัง ${retry} น. (เวลาไทย)`);
}

async function checkLoginLock(env, key) {
  const lock = await one(env.DB, 'SELECT resets_at FROM rate_limits WHERE key=? AND hits>=? AND resets_at>?', key, LOGIN_FAILURE_LIMIT, now());
  if (lock) throw loginLocked(lock.resets_at);
}

async function rejectLogin(env, key) {
  const time = now();
  const attempt = await one(env.DB, `INSERT INTO rate_limits(key,hits,resets_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET
      hits=CASE WHEN resets_at<=? THEN 1 WHEN hits<? THEN hits+1 ELSE hits END,
      resets_at=CASE WHEN resets_at<=? OR hits=? THEN excluded.resets_at ELSE resets_at END
    RETURNING hits,resets_at`,
    key, time + LOGIN_LOCK_MS, time, LOGIN_FAILURE_LIMIT, time, LOGIN_FAILURE_LIMIT - 1);
  if (attempt.hits >= LOGIN_FAILURE_LIMIT) throw loginLocked(attempt.resets_at);
  throw new HttpError(401, 'BAD_LOGIN', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
}

async function login(request, env, data, expectedRole) {
  const key = await loginDeviceKey(request, env);
  await checkLoginLock(env, key);
  await throttle(request, env, 'login', 30, 900_000);
  const username = clean(data.username, 80).toLowerCase();
  const password = String(data.password || '');
  const role = clean(data.role, 20);
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || role !== expectedRole || !password) return rejectLogin(env, key);
  const accountKey = await sha256(JSON.stringify([clean(env.RATE_SALT, 150), 'login-account', username]));
  const accountLimit = await one(env.DB, 'SELECT hits,resets_at FROM rate_limits WHERE key=? AND resets_at>?', accountKey, now());
  if (accountLimit?.hits >= 15) throw new HttpError(429, 'SLOW_DOWN', 'ลองเข้าสู่ระบบอีกครั้งในภายหลัง');
  const user = await one(env.DB, 'SELECT * FROM users WHERE username=? AND role=?', username, role);
  const dummySalt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const usable = !!user?.active && Number.isInteger(user.iterations) && user.iterations > 0 && user.iterations <= PASSWORD_ITERATIONS;
  const actualHash = await passwordHash(password, usable ? user.salt : dummySalt, usable ? user.iterations : PASSWORD_ITERATIONS);
  const valid = usable && equalHex(actualHash, user.password_hash);
  if (!valid) {
    const time = now();
    await run(env.DB, `INSERT INTO rate_limits(key,hits,resets_at) VALUES(?,1,?)
      ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN resets_at<=? THEN 1 ELSE hits+1 END,
      resets_at=CASE WHEN resets_at<=? THEN excluded.resets_at ELSE resets_at END`, accountKey,time+900_000,time,time);
    return rejectLogin(env, key);
  }
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const session = await run(env.DB, `INSERT INTO sessions(token_hash,user_id,expires_at,created_at)
    SELECT ?,id,?,? FROM users WHERE id=? AND active=1 AND role=? AND password_hash=? AND salt=?
    AND NOT EXISTS (SELECT 1 FROM rate_limits WHERE key=? AND hits>=? AND resets_at>?)`,
    await sha256(token), now() + SESSION_MS, now(), user.id, role, user.password_hash, user.salt, key, LOGIN_FAILURE_LIMIT, now());
  if (!session.meta.changes) {
    await checkLoginLock(env, key);
    throw new HttpError(401, 'BAD_LOGIN', 'ข้อมูลบัญชีเปลี่ยนแปลง กรุณาเข้าสู่ระบบใหม่');
  }
  await run(env.DB, 'DELETE FROM rate_limits WHERE key=? AND (hits<? OR resets_at<=?)', key, LOGIN_FAILURE_LIMIT, now());
  await audit(env.DB, username, 'login', user.id);
  const mfa = await one(env.DB,'SELECT enabled FROM mfa_accounts WHERE user_id=?',user.id);
  return ok({ user: { id: user.id, username, name: user.display_name, role, mustChangePassword: !!user.must_change_password, mfaRequired:!!mfa?.enabled, mfaSetupRequired:env.MFA_ENFORCE==='true'&&!mfa?.enabled } }, 200, { 'set-cookie': sessionCookie(token, SESSION_MS / 1000) });
}

async function startEmailLogin(request, env, data, expectedRole) {
  if(!env.GMAIL_CLIENT_ID||!env.GMAIL_CLIENT_SECRET||!env.GMAIL_SENDER)throw new HttpError(503,'EMAIL_UNAVAILABLE','ระบบส่งอีเมลยังตั้งค่าไม่ครบ');
  const refreshToken=await readGmailRefreshToken(env);if(!refreshToken)throw new HttpError(503,'EMAIL_UNAVAILABLE','ผู้ดูแลยังไม่ได้เชื่อม Gmail สำหรับส่งรหัส OTP');
  const deviceKey=await loginDeviceKey(request,env);await checkLoginLock(env,deviceKey);await throttle(request,env,'login-email',30,900_000);
  const username=clean(data.username,80).toLowerCase(),password=String(data.password||''),role=clean(data.role,20);
  if(!/^[a-z0-9._-]{3,40}$/.test(username)||role!==expectedRole||!password)return rejectLogin(env,deviceKey);
  const user=await one(env.DB,'SELECT * FROM users WHERE username=? AND role=? AND active=1',username,role);
  const dummySalt=bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const actual=await passwordHash(password,user?.salt||dummySalt,user?.iterations||PASSWORD_ITERATIONS);
  if(!user||!equalHex(actual,user.password_hash))return rejectLogin(env,deviceKey);
  if(!user.email||!/^\S+@\S+\.\S+$/.test(user.email))throw new HttpError(409,'EMAIL_REQUIRED','บัญชีนี้ยังไม่มีอีเมลยืนยัน กรุณาติดต่อผู้ดูแล');
  await throttle(request,env,`email-otp-${user.id}`,3,900_000);
  const recent=await one(env.DB,'SELECT sent_at FROM email_login_codes WHERE user_id=?',user.id);
  if(recent&&now()-recent.sent_at<60_000)throw new HttpError(429,'OTP_WAIT','รอสักครู่ก่อนขอรหัสใหม่');
  const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1_000_000).padStart(6,'0');
  await run(env.DB,'INSERT INTO email_login_codes(user_id,code_hash,expires_at,attempts,sent_at) VALUES(?,?,?,0,?) ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,sent_at=excluded.sent_at',user.id,await sha256(`${env.RATE_SALT}:${user.id}:${code}`),now()+5*60_000,now());
  try{await sendLoginCode(env,user.email,code,refreshToken);}catch{await run(env.DB,'DELETE FROM email_login_codes WHERE user_id=?',user.id);throw new HttpError(503,'EMAIL_UNAVAILABLE','ส่งรหัสไม่ได้ กรุณาติดต่อผู้ดูแลระบบ');}
  return ok({challenge:true});
}

async function verifyEmailLogin(request,env,data,expectedRole) {
  const deviceKey=await loginDeviceKey(request,env);await checkLoginLock(env,deviceKey);
  await throttle(request,env,`email-otp-verify-${clean(data.username,80).toLowerCase()}`,10,900_000);
  const username=clean(data.username,80).toLowerCase(),role=clean(data.role,20),code=String(data.code||'');
  const user=await one(env.DB,'SELECT * FROM users WHERE username=? AND role=? AND active=1',username,role);
  if(!user||role!==expectedRole||!/^\d{6}$/.test(code))throw new HttpError(401,'BAD_OTP','รหัสไม่ถูกต้องหรือหมดอายุ');
  const password=String(data.password||''),actual=await passwordHash(password,user.salt,user.iterations||PASSWORD_ITERATIONS);
  if(!password||!equalHex(actual,user.password_hash))return rejectLogin(env,deviceKey);
  const challenge=await one(env.DB,'SELECT * FROM email_login_codes WHERE user_id=? AND expires_at>? AND attempts<5',user.id,now());
  if(!challenge)throw new HttpError(401,'BAD_OTP','รหัสไม่ถูกต้องหรือหมดอายุ');
  const valid=equalHex(challenge.code_hash,await sha256(`${env.RATE_SALT}:${user.id}:${code}`));
  if(!valid){await run(env.DB,'UPDATE email_login_codes SET attempts=attempts+1 WHERE user_id=?',user.id);throw new HttpError(401,'BAD_OTP','รหัสไม่ถูกต้องหรือหมดอายุ');}
  await run(env.DB,'DELETE FROM email_login_codes WHERE user_id=?',user.id);
  await run(env.DB,'DELETE FROM rate_limits WHERE key=? AND (hits<? OR resets_at<=?)',deviceKey,LOGIN_FAILURE_LIMIT,now());
  const token=hex(crypto.getRandomValues(new Uint8Array(32)));
  await run(env.DB,'INSERT INTO sessions(token_hash,user_id,expires_at,created_at,mfa_verified) VALUES(?,?,?,?,1)',await sha256(token),user.id,now()+SESSION_MS,now());
  await audit(env.DB,username,'email_otp_login',user.id);
  return ok({user:{id:user.id,username,name:user.display_name,role,mustChangePassword:!!user.must_change_password,mfaRequired:false,mfaSetupRequired:false}},200,{'set-cookie':sessionCookie(token,SESSION_MS/1000)});
}

async function gmailOAuthStart(request,env){
  const admin=await actor(request,env,true);
  if(!env.GMAIL_CLIENT_ID||!env.GMAIL_CLIENT_SECRET||!env.GMAIL_TOKEN_KEY)throw new HttpError(503,'GMAIL_NOT_CONFIGURED','ผู้ดูแลระบบต้องตั้งค่า Gmail OAuth secrets ก่อน');
  const state=hex(crypto.getRandomValues(new Uint8Array(32))),redirectUri=new URL('/api/admin/auth/gmail/callback',request.url).href;
  await run(env.DB,'DELETE FROM gmail_oauth_states WHERE expires_at<=?',now());
  await run(env.DB,'INSERT INTO gmail_oauth_states(state_hash,user_id,expires_at) VALUES(?,?,?)',await sha256(state),admin.id,now()+600_000);
  const response=new Response(null,{status:302,headers:{location:`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({client_id:env.GMAIL_CLIENT_ID,redirect_uri:redirectUri,response_type:'code',scope:'https://www.googleapis.com/auth/gmail.send',access_type:'offline',prompt:'consent',state})}`,'cache-control':'no-store'}});
  await audit(env.DB,admin.username,'gmail_oauth_start',admin.id);return response;
}
async function gmailOAuthCallback(request,env){
  const url=new URL(request.url),state=url.searchParams.get('state')||'',code=url.searchParams.get('code')||'';
  if(!state||! /^[a-f0-9]{64}$/.test(state))throw new HttpError(400,'OAUTH_STATE','ยืนยันคำขอเชื่อม Gmail ไม่สำเร็จ กรุณาเริ่มใหม่');
  const pending=await one(env.DB,'SELECT user_id FROM gmail_oauth_states WHERE state_hash=? AND expires_at>?',await sha256(state),now());
  if(!pending)throw new HttpError(400,'OAUTH_STATE','คำขอเชื่อม Gmail หมดอายุหรือถูกใช้แล้ว กรุณาเริ่มใหม่');
  await run(env.DB,'DELETE FROM gmail_oauth_states WHERE state_hash=?',await sha256(state));
  const token=url.searchParams.get('error')?null:code;
  if(!token)throw new HttpError(400,'OAUTH_DENIED','Google ไม่อนุญาตการเชื่อม Gmail');
  const admin=await one(env.DB,"SELECT id,username FROM users WHERE id=? AND role='admin' AND active=1",pending.user_id);if(!admin)throw new HttpError(403,'FORBIDDEN','บัญชีผู้ดูแลนี้ใช้เชื่อม Gmail ไม่ได้');
  const redirectUri=new URL('/api/admin/auth/gmail/callback',request.url).href;
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code,client_id:env.GMAIL_CLIENT_ID,client_secret:env.GMAIL_CLIENT_SECRET,redirect_uri:redirectUri,grant_type:'authorization_code'})});
  if(!response.ok)throw new HttpError(502,'OAUTH_EXCHANGE','Google ยืนยันการเชื่อม Gmail ไม่สำเร็จ');
  const tokens=await response.json();if(!tokens.refresh_token)throw new HttpError(502,'OAUTH_REFRESH_MISSING','Google ไม่ได้ส่ง refresh token กรุณาเริ่มเชื่อมใหม่และอนุญาตอีกครั้ง');
  await saveGmailRefreshToken(env,tokens.refresh_token,admin.username);
  await audit(env.DB,admin.username,'gmail_oauth_connected',admin.id);
  return new Response('<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>เชื่อม Gmail สำเร็จ · LightFix</title><body style="font:18px system-ui;max-width:40rem;margin:4rem auto;padding:1rem;color:#123b3f"><h1>เชื่อม Gmail สำเร็จ</h1><p>บัญชีผู้ส่งอีเมล OTP เชื่อมกับ LightFix แล้ว ปิดหน้านี้และกลับไปหน้าเจ้าหน้าที่ได้</p><a href="/admin">กลับหน้าเจ้าหน้าที่</a></body></html>',{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"}});
}

async function mfaLimit(env,user) {
  const key=await sha256(JSON.stringify([clean(env.RATE_SALT,150),'mfa-attempt',user.id]));
  const time=now();
  const row=await one(env.DB,`INSERT INTO rate_limits(key,hits,resets_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN resets_at<=? THEN 1 ELSE hits+1 END,
    resets_at=CASE WHEN resets_at<=? THEN excluded.resets_at ELSE resets_at END RETURNING hits`,key,time+900000,time,time);
  if(row.hits>10)throw new HttpError(429,'SLOW_DOWN','ลองยืนยันอีกครั้งในภายหลัง');
}

async function changePassword(request, env, data, expectedRole) {
  const user = await actor(request, env, false, true);
  if (user.role !== expectedRole) throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์ใช้ทางเข้านี้');
  const password = String(data.password || '');
  if (password.length < 12 || password.length > 200) throw new HttpError(400, 'PASSWORD_INVALID', 'รหัสผ่านใหม่ต้องมี 12 ถึง 200 ตัวอักษร');
  const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(password, salt);
  const sessionHash = await sha256(cookieValue(request, COOKIE));
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET password_hash=?,salt=?,iterations=?,must_change_password=0 WHERE id=?
      AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?)`).bind(hash, salt, PASSWORD_ITERATIONS, user.id, sessionHash, user.id, now()),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND token_hash<>?
      AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?)`).bind(user.id, sessionHash, sessionHash, user.id, now())
  ]);
  if (!results[0].meta.changes) throw new HttpError(401, 'LOGIN_REQUIRED', 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  await audit(env.DB, user.username, 'change_password', user.id);
  return true;
}

async function logout(request, env) {
  const token = cookieValue(request, COOKIE);
  if (token) await run(env.DB, 'DELETE FROM sessions WHERE token_hash=?', await sha256(token));
  return ok(true, 200, { 'set-cookie': sessionCookie('', 0) });
}

async function workspace(request, env, expectedRole) {
  const user = await actor(request, env);
  if (user.role !== expectedRole) throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์เข้าพื้นที่นี้');
  const admin = user.role === 'admin';
  const reports = await all(env.DB, `${PUBLIC_REPORT_SQL} ${admin ? '' : `WHERE (r.status=0 AND (r.assigned_user_id IS NULL OR r.assigned_user_id=?)
    AND NOT EXISTS (SELECT 1 FROM jobs active WHERE active.pole=r.pole AND active.status=1
      AND COALESCE(active.assigned_user_id,active.technician_id)<>?))
    OR COALESCE(j.assigned_user_id,j.technician_id)=?`} ORDER BY r.created_at DESC LIMIT 500`, ...(admin ? [] : [user.id, user.id, user.id]));
  const jobs = await all(env.DB, `SELECT j.*,u.display_name AS technician_name FROM jobs j LEFT JOIN users u ON u.id=j.technician_id ${admin ? '' : 'WHERE COALESCE(j.assigned_user_id,j.technician_id)=?'} ORDER BY j.started_at DESC LIMIT 500`, ...(admin ? [] : [user.id]));
  const poles = await all(env.DB, `SELECT p.*,(SELECT COUNT(*) FROM reports r WHERE r.pole=p.pole AND r.status<>3) AS report_count,
    (SELECT COUNT(*) FROM reports r WHERE r.pole=p.pole AND r.status<2) AS open_count,
    (SELECT COUNT(*) FROM jobs j WHERE j.pole=p.pole AND j.status=2) AS repair_count,
    (SELECT COUNT(*) FROM reports r WHERE r.pole=p.pole) AS total_report_count,
    (SELECT COUNT(*) FROM jobs j WHERE j.pole=p.pole) AS job_count,
    COALESCE((SELECT revision FROM pole_work_state w WHERE w.pole=p.pole),0) AS work_revision
    FROM poles p ORDER BY p.pole LIMIT 1000`);
  const notifications = await all(env.DB, `SELECT id,title,body,report_ids,created_at,read_at FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100`, user.id);
  const chatUnread = await one(env.DB, 'SELECT COUNT(*) AS count FROM chat_messages WHERE recipient_id=? AND read_at IS NULL', user.id);
  const result = {
    displaySettings: await readDisplaySettings(env),
    user: { id: user.id, username: user.username, name: user.display_name, role: user.role, mfaEnabled:!!user.mfa_enabled },
    reports: reports.map(r => ({ ...publicReport(r), ...(admin ? {photoPrivacy:{hideBefore:!!r.hide_before,hideAfter:!!r.hide_after,hasBefore:!!r.before_photo_key,hasAfter:!!r.after_photo_key}} : {}), contactType: r.contact_type, contactValue: r.contact_value, reporterName: r.reporter_name,
      jobId: r.job_id, assignedId: r.assigned_user_id, instructions: r.instructions, dueAt: r.due_at })),
    jobs, poles, notifications, causes: CAUSES, chat_unread: chatUnread.count
  };
  if (admin) {
    result.users = await all(env.DB, `SELECT u.id,u.username,u.display_name,u.role,u.active,u.created_at,
      u.email,
      COALESCE((SELECT enabled FROM mfa_accounts WHERE user_id=u.id),0) AS mfa_enabled,
      (SELECT COUNT(*) FROM reports r WHERE r.assigned_user_id=u.id) AS report_count,
      (SELECT COUNT(*) FROM jobs j WHERE j.technician_id=u.id OR j.assigned_user_id=u.id) AS job_count
      FROM users u ORDER BY u.created_at DESC LIMIT 500`);
    result.registrations = await all(env.DB, `SELECT r.*,u.username,u.display_name FROM registrations r JOIN users u ON u.id=r.user_id ORDER BY r.requested_at DESC LIMIT 500`);
  }
  return result;
}

async function readDisplaySettings(env) {
  try {
    const row=await one(env.DB,'SELECT group_reports, show_cancel, show_photo_controls FROM display_settings WHERE id=1');
    return {groupReports:!!row?.group_reports,showCancel:!!row?.show_cancel,showPhotoControls:row ? !!row.show_photo_controls : true};
  } catch(error) {
    // During a staged deployment the new table or column may not exist yet.
    if (!/no such (?:table|column).*display_settings|no such column.*show_photo_controls/i.test(String(error.message))) throw error;
    return {groupReports:true,showCancel:false,showPhotoControls:true};
  }
}

async function updateDisplaySettings(request,env) {
  const user=await actor(request,env,true), data=await body(request);
  const columns={groupReports:'group_reports',showCancel:'show_cancel',showPhotoControls:'show_photo_controls'};
  if(!Object.hasOwn(columns,data.setting)||typeof data.value!=='boolean') throw new HttpError(400,'INVALID_SETTINGS','ตรวจสอบการตั้งค่าแล้วลองอีกครั้ง');
  try {
    const result=await run(env.DB,`UPDATE display_settings SET ${columns[data.setting]}=? WHERE id=1`,Number(data.value));
    if(!result.meta?.changes) throw new HttpError(503,'SETTINGS_NOT_READY','ยังไม่ได้ตั้งค่าฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบ');
  } catch(error) {
    if(/no such (?:table|column)/i.test(String(error.message))) throw new HttpError(503,'SETTINGS_NOT_READY','ยังไม่ได้ตั้งค่าฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบ');
    throw error;
  }
  await audit(env.DB,user.username,'update_display_settings','display',JSON.stringify(data));
  return readDisplaySettings(env);
}

async function register(env, data, expectedRole) {
  const username = clean(data.username, 80).toLowerCase();
  const name = clean(data.name, 100);
  const password = String(data.password || '');
  const email = clean(data.email, 254).toLowerCase();
  const role = clean(data.role, 20);
  const contactInfo = clean(data.contact, 150);
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !name || role !== expectedRole || password.length < 12 || password.length > 200 || !contactInfo || !/^\S+@\S+\.\S+$/.test(email)) {
    throw new HttpError(400, 'INVALID_REGISTRATION', 'ตรวจสอบชื่อผู้ใช้ ชื่อแสดง อีเมล ช่องทางติดต่อ และรหัสผ่าน 12 ถึง 200 ตัวอักษร');
  }
  if (await one(env.DB, 'SELECT id FROM users WHERE username=?', username)) throw new HttpError(409, 'USERNAME_EXISTS', 'ชื่อผู้ใช้นี้ถูกใช้แล้ว');
  if (await one(env.DB, 'SELECT id FROM users WHERE email=?', email)) throw new HttpError(409, 'EMAIL_EXISTS', 'อีเมลนี้ถูกใช้กับบัญชีอื่นแล้ว');
  const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const iterations = PASSWORD_ITERATIONS;
  const hash = await passwordHash(password, salt, iterations);
  const userId = id(), registrationId = id(), time = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO users(id,username,display_name,role,password_hash,salt,iterations,active,created_at,email)
      VALUES(?,?,?,?,?,?,?,0,?,?)`).bind(userId, username, name, role, hash, salt, iterations, time, email),
    env.DB.prepare(`INSERT INTO registrations(id,user_id,requested_role,status,requested_at,contact)
      VALUES(?,?,?,'pending',?,?)`).bind(registrationId, userId, role, time, contactInfo)
  ]);
  await audit(env.DB, username, 'register_pending', userId);
  return { pending: true };
}

async function upsertPole(request, env, data) {
  const user = await actor(request, env, true);
  const pole = poleNumber(data.pole);
  const location = clean(data.location, 200);
  const model = clean(data.model, 100);
  const installedAt = clean(data.installedAt, 30);
  const notes = clean(data.notes, 1000);
  const lat = data.lat === '' || data.lat == null ? null : Number(data.lat);
  const lng = data.lng === '' || data.lng == null ? null : Number(data.lng);
  if ((lat === null) !== (lng === null) || (lat !== null && (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180))) {
    throw new HttpError(400, 'INVALID_COORDINATES', 'ตรวจสอบพิกัดละติจูดและลองจิจูด');
  }
  const active = data.active === false ? 0 : 1;
  const time = now();
  await run(env.DB, `INSERT INTO poles(pole,location,lat,lng,model,installed_at,notes,active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(pole) DO UPDATE SET location=excluded.location,lat=excluded.lat,lng=excluded.lng,
    model=excluded.model,installed_at=excluded.installed_at,notes=excluded.notes,active=excluded.active,updated_at=excluded.updated_at`,
    pole, location, lat, lng, model, installedAt, notes, active, time, time);
  await audit(env.DB, user.username, 'save_pole', pole);
  await run(env.DB, 'INSERT INTO pole_work_state(pole,revision,updated_at) VALUES(?,0,?) ON CONFLICT(pole) DO NOTHING', pole, time);
  return { pole };
}

async function createPolesBatch(request, env, data) {
  await actor(request, env, true);
  if (!Array.isArray(data.poles) || data.poles.length < 1 || data.poles.length > 100) {
    throw new HttpError(400, 'INVALID_POLES', 'กรอกหมายเลขเสา 1 ถึง 100 หมายเลข');
  }
  const poles = data.poles.map(normalizePoleInput);
  if (poles.some(pole => !pole)) throw new HttpError(400, 'INVALID_POLE', 'หมายเลขเสาต้องเป็นตัวเลข 1 ถึง 4 หลัก');
  if (new Set(poles).size !== poles.length) throw new HttpError(400, 'DUPLICATE_POLES', 'มีหมายเลขเสาซ้ำในรายการ');
  const existing = await all(env.DB, `SELECT pole FROM poles WHERE pole IN (${poles.map(() => '?').join(',')})`, ...poles);
  if (existing.length) throw new HttpError(409, 'POLE_EXISTS', `เสา ${existing.slice(0, 3).map(row => row.pole).join(', ')} มีอยู่แล้ว`);
  const count = await one(env.DB, 'SELECT COUNT(*) AS total FROM poles');
  if (count.total + poles.length > 1000) throw new HttpError(400, 'POLE_LIMIT', 'ระบบแสดงข้อมูลได้สูงสุด 1000 เสา กรุณาติดต่อผู้ดูแล');
  const time = now();
  try {
    await env.DB.batch(poles.flatMap(pole => [
      env.DB.prepare('INSERT INTO poles(pole,created_at,updated_at) VALUES(?,?,?)').bind(pole, time, time),
      env.DB.prepare('INSERT INTO pole_work_state(pole,revision,updated_at) VALUES(?,0,?)').bind(pole, time)
    ]));
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(String(error.message))) throw new HttpError(409, 'POLE_EXISTS', 'มีหมายเลขเสาที่เพิ่งถูกเพิ่ม กรุณาโหลดรายการใหม่');
    throw error;
  }
  return { poles, count: poles.length };
}

async function deletePole(request, env, poleValue, data) {
  const admin = await actor(request, env, true);
  const pole = poleNumber(poleValue);
  if (clean(data.confirm, 20).toUpperCase() !== pole) throw new HttpError(400, 'CONFIRM_REQUIRED', 'พิมพ์หมายเลขเสาให้ตรงก่อนลบ');
  const found = await one(env.DB, `SELECT p.pole,
    (SELECT COUNT(*) FROM reports WHERE pole=p.pole) AS report_count,
    (SELECT COUNT(*) FROM jobs WHERE pole=p.pole) AS job_count
    FROM poles p WHERE p.pole=?`, pole);
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบเสานี้');
  if (found.report_count || found.job_count) throw new HttpError(409, 'POLE_HAS_HISTORY', 'เสานี้มีเรื่องแจ้งหรือประวัติซ่อม กรุณาปิดใช้งานแทนการลบ');
  const result = await run(env.DB, `DELETE FROM poles WHERE pole=?
    AND NOT EXISTS(SELECT 1 FROM reports WHERE pole=?)
    AND NOT EXISTS(SELECT 1 FROM jobs WHERE pole=?)`, pole, pole, pole);
  if (!result.meta.changes) throw new HttpError(409, 'STATUS_CHANGED', 'ข้อมูลเสาเปลี่ยนไป กรุณารีเฟรช');
  await audit(env.DB, admin.username, 'delete_pole', pole);
  return { pole };
}

async function startJob(request, env, data) {
  const user = await actor(request, env);
  const pole = poleNumber(data.pole);
  const ids = data.reportIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length || ids.some(x => !/^[a-f0-9]{32}$/.test(x))) {
    throw new HttpError(400, 'INVALID_SELECTION', 'เลือกเรื่องแจ้ง 1 ถึง 3 เรื่องของเสาเดียวกัน');
  }
  const reports = await all(env.DB, `SELECT id,pole,status,assigned_user_id,instructions,due_at FROM reports WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  if (reports.length !== ids.length || reports.some(r => r.pole !== pole || r.status !== 0 || (user.role !== 'admin' && r.assigned_user_id && r.assigned_user_id !== user.id))) {
    throw new HttpError(409, 'STATUS_CHANGED', 'รายการเปลี่ยนไปแล้ว กรุณารีเฟรช');
  }
  const active = await one(env.DB, 'SELECT id,technician_id,assigned_user_id,instructions,due_at FROM jobs WHERE pole=? AND status=1', pole);
  const owner = active?.assigned_user_id || active?.technician_id;
  if (active && user.role !== 'admin' && owner !== user.id) throw new HttpError(403, 'FORBIDDEN', 'เสานี้มีช่างคนอื่นกำลังซ่อม');
  if (active && reports.some(r => r.assigned_user_id && r.assigned_user_id !== owner)) {
    throw new HttpError(409, 'WORK_CHANGED', 'เรื่องนี้มอบหมายให้ช่างคนอื่น กรุณาเปลี่ยนผู้รับผิดชอบก่อนรับเพิ่ม');
  }
  if (!active && new Set(reports.map(r => r.assigned_user_id).filter(Boolean)).size > 1) {
    throw new HttpError(409, 'WORK_CHANGED', 'เรื่องที่เลือกมีผู้รับผิดชอบต่างกัน กรุณาเลือกใหม่หรือเปลี่ยนผู้รับผิดชอบ');
  }
  const jobId = active?.id || id(), time = now();
  const placeholders = ids.map(() => '?').join(',');
  const allowed = user.role === 'admin' ? '' : 'AND (assigned_user_id IS NULL OR assigned_user_id=?)';
  const selectionCheck = id();
  const statements = active ? [env.DB.prepare(`INSERT INTO work_mutation_checks(operation_id,valid)
    VALUES(?,(SELECT COUNT(*)=? FROM reports WHERE id IN (${placeholders}) AND pole=? AND status=0 AND (assigned_user_id IS NULL OR assigned_user_id=?))
      AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND status=1))`)
    .bind(selectionCheck, ids.length, ...ids, pole, owner, jobId)] : [env.DB.prepare(`INSERT INTO jobs(id,pole,status,started_at,technician_id,assigned_user_id,instructions,due_at)
    SELECT ?,?,1,?,?,?,?,? WHERE (SELECT COUNT(*) FROM reports WHERE id IN (${placeholders}) AND pole=? AND status=0 ${allowed})=?`)
    .bind(jobId, pole, time, user.id, reports[0].assigned_user_id || null, reports[0].instructions || '', reports[0].due_at || null, ...ids, pole, ...(user.role === 'admin' ? [] : [user.id]), ids.length)];
  const assignee = owner || reports[0].assigned_user_id || user.id;
  for (const reportId of ids) statements.push(env.DB.prepare(`UPDATE reports SET status=1,job_id=?,assigned_user_id=COALESCE(assigned_user_id,?),
    instructions=COALESCE(NULLIF(instructions,''),?),due_at=COALESCE(due_at,?)
    WHERE id=? AND pole=? AND status=0 AND (assigned_user_id IS NULL OR assigned_user_id=?) AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND status=1)`)
    .bind(jobId, assignee, active?.instructions || '', active?.due_at ?? null, reportId, pole, assignee, jobId));
  if (active) statements.push(env.DB.prepare('DELETE FROM work_mutation_checks WHERE operation_id=?').bind(selectionCheck));
  const result = await commitWork(env, user, pole, data.workRevision, statements);
  if (result.some(statement => statement.meta.changes !== 1)) throw new HttpError(409, 'STATUS_CHANGED', 'รายการเปลี่ยนไปแล้ว กรุณารีเฟรช');
  await audit(env.DB, user.username, active ? 'add_to_job' : 'start', jobId);
  return { id: jobId };
}

async function saveNote(request, env, jobId, data) {
  const user = await actor(request, env);
  const job = await one(env.DB, 'SELECT id,pole,technician_id,assigned_user_id,status FROM jobs WHERE id=?', jobId);
  if (!job || job.status !== 1 || (user.role !== 'admin' && (job.assigned_user_id || job.technician_id) !== user.id)) {
    throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์อัปเดตงานนี้');
  }
  await commitWork(env, user, job.pole, data.workRevision, [env.DB.prepare('UPDATE jobs SET public_note=? WHERE id=?').bind(clean(data.note, 500), jobId)]);
  await audit(env.DB, user.username, 'note', jobId);
  return true;
}

async function finishJob(request, env, jobId, data) {
  const user = await actor(request, env);
  const job = await one(env.DB, 'SELECT * FROM jobs WHERE id=?', jobId);
  if (!job || job.status !== 1 || (user.role !== 'admin' && (job.assigned_user_id || job.technician_id) !== user.id)) {
    throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์ปิดงานนี้');
  }
  const cause = clean(data.cause, 100);
  const detail = clean(data.causeDetail, 500);
  if (!CAUSES.includes(cause) || (cause === 'อื่น ๆ' && !detail)) throw new HttpError(400, 'CAUSE_REQUIRED', 'เลือกสาเหตุที่ตรวจพบ');
  const photo = decodePhoto(data.photo);
  if (!photo) throw new HttpError(400, 'PHOTO_REQUIRED', 'เพิ่มรูปหลังซ่อมก่อนปิดงาน');
  const allReports = await all(env.DB, 'SELECT id,before_photo_key FROM reports WHERE job_id=? AND status=1', jobId);
  const reportId = data.reportId;
  if (reportId !== undefined && (typeof reportId !== 'string' || !/^[a-f0-9]{32}$/.test(reportId) || !allReports.some(r => r.id === reportId))) {
    throw new HttpError(409, 'STATUS_CHANGED', 'เรื่องนี้เปลี่ยนสถานะแล้ว กรุณาโหลดงานล่าสุด');
  }
  if (!allReports.length) throw new HttpError(409, 'STATUS_CHANGED', 'ไม่มีเรื่องที่กำลังซ่อม');
  const reports = reportId ? allReports.filter(r => r.id === reportId) : allReports;
  const partial = !!reportId && allReports.length > 1;
  const completedJobId = partial ? id() : jobId;
  const repairFolder = `repaired/${job.pole}/${jobId}-${id()}`;
  const key = `${repairFolder}/after/${job.pole}.${photo.ext}`;
  const createdKeys = [];
  try {
    await env.PHOTOS.put(key, photo.bytes, { httpMetadata: { contentType: photo.type } });
    createdKeys.push(key);
    const movedPhotos = [];
    for (const report of reports) {
      if (!report.before_photo_key) continue;
      const oldPhoto = await env.PHOTOS.get(report.before_photo_key);
      if (!oldPhoto) throw new HttpError(409, 'PHOTO_MISSING', 'ไม่พบรูปก่อนซ่อม กรุณาแจ้งผู้ดูแลระบบ');
      const newKey = `${repairFolder}/before/${report.id}/${job.pole}.${report.before_photo_key.split('.').at(-1)}`;
      await env.PHOTOS.put(newKey, await oldPhoto.arrayBuffer(), { httpMetadata: oldPhoto.httpMetadata });
      createdKeys.push(newKey);
      movedPhotos.push({ id: report.id, oldKey: report.before_photo_key, newKey });
    }
    const completedAt = now();
    const closeJob = partial
      ? env.DB.prepare(`INSERT INTO jobs(id,pole,status,started_at,completed_at,after_photo_key,public_note,cause,cause_detail,technician_id,assigned_user_id,instructions,due_at)
          SELECT ?,pole,2,started_at,?,?,?,?,?,technician_id,assigned_user_id,instructions,due_at FROM jobs
          WHERE id=? AND status=1 AND EXISTS(SELECT 1 FROM reports WHERE id=? AND job_id=? AND status=1)`)
        .bind(completedJobId, completedAt, key, clean(data.note, 500), cause, detail, jobId, reportId, jobId)
      : env.DB.prepare(`UPDATE jobs SET status=2,completed_at=?,after_photo_key=?,cause=?,cause_detail=?,public_note=?
          WHERE id=? AND status=1 AND (SELECT COUNT(*) FROM reports WHERE job_id=? AND status=1)=?`)
        .bind(completedAt, key, cause, detail, clean(data.note, 500), jobId, jobId, reports.length);
    const closeReports = partial
      ? env.DB.prepare(`UPDATE reports SET status=2,job_id=? WHERE id=? AND job_id=? AND status=1
          AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND status=2 AND after_photo_key=?)`)
        .bind(completedJobId, reportId, jobId, completedJobId, key)
      : env.DB.prepare(`UPDATE reports SET status=2 WHERE job_id=? AND status=1
          AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND status=2 AND after_photo_key=?)`).bind(jobId, jobId, key);
    const result = await commitWork(env, user, job.pole, data.workRevision, [
      closeJob, closeReports,
      ...movedPhotos.map(({ id: movedId, newKey }) => env.DB.prepare(`UPDATE reports SET before_photo_key=?
        WHERE id=? AND job_id=? AND status=2 AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND after_photo_key=?)`)
        .bind(newKey, movedId, completedJobId, completedJobId, key))
    ]);
    if (result[0].meta.changes !== 1 || result[1].meta.changes !== reports.length) {
      throw new HttpError(409, 'STATUS_CHANGED', 'งานเปลี่ยนสถานะแล้ว กรุณารีเฟรช');
    }
    await Promise.allSettled(movedPhotos.map(({ oldKey }) => env.PHOTOS.delete(oldKey)));
  } catch (e) {
    await discardUnreferencedPhotos(env, createdKeys);
    throw e;
  }
  await audit(env.DB, user.username, 'finish', completedJobId);
  return { id: completedJobId };
}

async function assign(request, env, data) {
  const user = await actor(request, env, true);
  const pole = poleNumber(data.pole);
  const technicianId = clean(data.technicianId, 32);
  const technician = await one(env.DB, `SELECT id,display_name FROM users WHERE id=? AND role='technician' AND active=1`, technicianId);
  if (!technician) throw new HttpError(400, 'TECHNICIAN_UNAVAILABLE', 'ไม่พบช่างที่ใช้งานได้');
  const ids = data.reportIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length || ids.some(x => !/^[a-f0-9]{32}$/.test(x))) {
    throw new HttpError(400, 'INVALID_SELECTION', 'เลือกเรื่องแจ้ง 1 ถึง 3 เรื่อง');
  }
  const reports = await all(env.DB, `SELECT id,pole,status,job_id FROM reports WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  const open = await one(env.DB, 'SELECT COUNT(*) AS count FROM reports WHERE pole=? AND status<2', pole);
  if (open.count !== ids.length) throw new HttpError(409, 'WORK_CHANGED', 'กรุณาโหลดข้อมูลล่าสุดเพื่อมอบหมายเรื่องเปิดทั้งหมดของเสาเดียวกัน');
  if (reports.length !== ids.length || reports.some(r => r.pole !== pole || r.status > 1)) throw new HttpError(409, 'STATUS_CHANGED', 'รายการเปลี่ยนไปแล้ว กรุณารีเฟรช');
  const instructions = clean(data.instructions, 1000);
  const dueAt = data.dueAt ? Number(data.dueAt) : null;
  if (dueAt !== null && (!Number.isFinite(dueAt) || dueAt <= now())) throw new HttpError(400, 'INVALID_DUE', 'กำหนดส่งต้องเป็นเวลาในอนาคต');
  const statements = ids.map(reportId => env.DB.prepare(`UPDATE reports SET assigned_user_id=?,instructions=?,due_at=? WHERE id=? AND status<2`).bind(technicianId, instructions, dueAt, reportId));
  const jobIds = [...new Set(reports.map(r => r.job_id).filter(Boolean))];
  for (const jobId of jobIds) statements.push(env.DB.prepare(`UPDATE jobs SET assigned_user_id=?,instructions=?,due_at=? WHERE id=? AND status=1`).bind(technicianId, instructions, dueAt, jobId));
  statements.push(env.DB.prepare('INSERT INTO notifications(id,user_id,created_at,title,body,report_ids) VALUES(?,?,?,?,?,?)').bind(id(), technicianId, now(), `งานมอบหมาย: ${pole}`, instructions || 'มีงานใหม่ กรุณาตรวจสอบรายการงาน', JSON.stringify(ids)));
  await commitWork(env, user, pole, data.workRevision, statements);
  await audit(env.DB, user.username, 'assign', pole);
  return true;
}

async function reviewRegistration(request, env, registrationId, data) {
  const user = await actor(request, env, true);
  const decision = clean(data.decision, 20);
  if (!['approved', 'rejected'].includes(decision)) throw new HttpError(400, 'INVALID_DECISION', 'เลือกอนุมัติหรือปฏิเสธ');
  const registration = await one(env.DB, `SELECT id,user_id,status FROM registrations WHERE id=?`, registrationId);
  if (!registration || registration.status !== 'pending') throw new HttpError(409, 'STATUS_CHANGED', 'คำขอเปลี่ยนสถานะแล้ว');
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET active=? WHERE id=? AND EXISTS(SELECT 1 FROM registrations WHERE id=? AND status='pending')`)
      .bind(decision === 'approved' ? 1 : 0, registration.user_id, registrationId),
    env.DB.prepare(`UPDATE registrations SET status=?,reviewed_at=?,reviewed_by=?,reason=? WHERE id=? AND status='pending'`)
      .bind(decision, now(), user.username, clean(data.reason, 500), registrationId)
  ]);
  if (!results[1].meta.changes) throw new HttpError(409, 'STATUS_CHANGED', 'คำขอเปลี่ยนสถานะแล้ว');
  await audit(env.DB, user.username, `registration_${decision}`, registration.user_id);
  return true;
}

async function updateUser(request, env, userId, data) {
  const admin = await actor(request, env, true);
  const target = await one(env.DB, 'SELECT id,role,active FROM users WHERE id=?', userId);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบบัญชีนี้');
  const name = clean(data.name, 100);
  const role = clean(data.role, 20);
  const email=clean(data.email,254).toLowerCase();
  const active = data.active === false ? 0 : 1;
  if (!name || !['admin', 'technician'].includes(role) || !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'INVALID_ACCOUNT', 'ตรวจสอบชื่อ บทบาท และอีเมล');
  if (target.id === admin.id && (role !== 'admin' || !active)) throw new HttpError(400, 'SELF_LOCKOUT', 'ไม่สามารถปิดสิทธิ์ผู้ดูแลของตนเอง');
  if(await one(env.DB,'SELECT id FROM users WHERE email=? AND id<>?',email,userId))throw new HttpError(409,'EMAIL_EXISTS','อีเมลนี้ถูกใช้กับบัญชีอื่นแล้ว');
  await run(env.DB, 'UPDATE users SET display_name=?,role=?,active=?,email=? WHERE id=?', name, role, active, email||null, userId);
  if (!active) await run(env.DB, 'DELETE FROM sessions WHERE user_id=?', userId);
  await audit(env.DB, admin.username, 'save_account', userId);
  return true;
}

async function createUser(request, env, data) {
  const admin = await actor(request, env, true);
  const username = clean(data.username, 80).toLowerCase();
  const name = clean(data.name, 100);
  const role = clean(data.role, 20);
  const email=clean(data.email,254).toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !name || !['admin', 'technician'].includes(role) || (email && !/^\S+@\S+\.\S+$/.test(email))) {
    throw new HttpError(400, 'INVALID_ACCOUNT', 'กรอกชื่อผู้ใช้ ชื่อที่แสดง บทบาท และอีเมลให้ถูกต้อง');
  }
  if(email&&await one(env.DB,'SELECT id FROM users WHERE email=?',email))throw new HttpError(409,'EMAIL_EXISTS','อีเมลนี้ถูกใช้กับบัญชีอื่นแล้ว');
  const temporaryPassword = bytesToBase64(crypto.getRandomValues(new Uint8Array(20))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(temporaryPassword, salt);
  const userId = id();
  const result = await run(env.DB, `INSERT INTO users(id,username,display_name,role,password_hash,salt,iterations,must_change_password,active,created_at,email)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING`, userId, username, name, role, hash, salt, PASSWORD_ITERATIONS, 1, 1, now(),email||null);
  if (!result.meta.changes) throw new HttpError(409, 'USERNAME_EXISTS', 'ชื่อผู้ใช้นี้ถูกใช้แล้ว');
  await audit(env.DB, admin.username, 'create_account', userId);
  return { id: userId, username, temporaryPassword };
}

async function deleteUser(request, env, userId, data) {
  const admin = await actor(request, env, true);
  if (userId === admin.id) throw new HttpError(400, 'SELF_DELETE', 'ไม่สามารถลบบัญชีที่กำลังใช้งาน');
  const target = await one(env.DB, `SELECT u.id,u.username,
    (SELECT COUNT(*) FROM reports WHERE assigned_user_id=u.id) AS report_count,
    (SELECT COUNT(*) FROM jobs WHERE technician_id=u.id OR assigned_user_id=u.id) AS job_count
    FROM users u WHERE u.id=?`, userId);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบบัญชีนี้');
  if (clean(data.confirm, 80).toLowerCase() !== target.username.toLowerCase()) throw new HttpError(400, 'CONFIRM_REQUIRED', 'พิมพ์ชื่อผู้ใช้ให้ตรงก่อนลบ');
  if (target.report_count || target.job_count) throw new HttpError(409, 'USER_HAS_HISTORY', 'บัญชีนี้เกี่ยวข้องกับงานหรือเรื่องแจ้ง กรุณาปิดใช้งานแทนการลบ');
  try {
    const results = await env.DB.batch([
      env.DB.prepare('DELETE FROM registrations WHERE user_id=?').bind(userId),
      env.DB.prepare('DELETE FROM users WHERE id=?').bind(userId)
    ]);
    if (!results[1].meta.changes) throw new HttpError(409, 'STATUS_CHANGED', 'ข้อมูลบัญชีเปลี่ยนไป กรุณารีเฟรช');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (/foreign key constraint failed/i.test(String(error.message))) throw new HttpError(409, 'USER_HAS_HISTORY', 'บัญชีนี้เกี่ยวข้องกับข้อมูลอื่น กรุณาปิดใช้งานแทนการลบ');
    throw error;
  }
  await run(env.DB, 'DELETE FROM login_attempts WHERE username=?', target.username);
  await audit(env.DB, admin.username, 'delete_account', userId);
  return { username: target.username };
}

async function resetPassword(request, env, userId) {
  const admin = await actor(request, env, true);
  const target = await one(env.DB, 'SELECT id FROM users WHERE id=?', userId);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบบัญชีนี้');
  if (target.id === admin.id) throw new HttpError(400, 'SELF_RESET', 'เปลี่ยนรหัสของตนเองผ่านหน้าบัญชี');
  const temporaryPassword = bytesToBase64(crypto.getRandomValues(new Uint8Array(20))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(temporaryPassword, salt);
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET password_hash=?,salt=?,iterations=?,must_change_password=1 WHERE id=?`).bind(hash, salt, PASSWORD_ITERATIONS, userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(userId)
  ]);
  await audit(env.DB, admin.username, 'reset_password', userId);
  return { temporaryPassword };
}

async function resetAuthenticator(request,env,userId,data) {
  const admin=await actor(request,env,true);
  if(!admin.mfa_enabled||!admin.mfa_verified)throw new HttpError(403,'MFA_REQUIRED','ผู้ดูแลต้องยืนยัน Authenticator ก่อน');
  if(userId===admin.id)throw new HttpError(400,'SELF_RESET','ติดต่อผู้ดูแลอีกคนเพื่อกู้การเข้าถึง');
  const reason=clean(data.reason,500);
  if(!reason)throw new HttpError(400,'NOTE_REQUIRED','ระบุเหตุผลหลังตรวจสอบตัวตนเจ้าของบัญชี');
  const target=await one(env.DB,'SELECT id FROM users WHERE id=?',userId);
  if(!target)throw new HttpError(404,'NOT_FOUND','ไม่พบบัญชีนี้');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').bind(userId),
    env.DB.prepare('DELETE FROM mfa_accounts WHERE user_id=?').bind(userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(userId)
  ]);
  await audit(env.DB,admin.username,'reset_authenticator',userId,reason);
  return true;
}

async function notify(request, env, data) {
  const admin = await actor(request, env, true);
  const technician = await one(env.DB, `SELECT id FROM users WHERE id=? AND role='technician' AND active=1`, clean(data.technicianId, 32));
  const title = clean(data.title, 150), message = clean(data.body, 1000);
  if (!technician || !title || !message) throw new HttpError(400, 'INVALID_MESSAGE', 'เลือกช่างและกรอกหัวข้อกับข้อความ');
  await run(env.DB, 'INSERT INTO notifications(id,user_id,created_at,title,body) VALUES(?,?,?,?,?)', id(), technician.id, now(), title, message);
  await audit(env.DB, admin.username, 'message', technician.id);
  return true;
}

async function readNotification(request, env, notificationId) {
  const user = await actor(request, env);
  await run(env.DB, 'UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL', now(), notificationId, user.id);
  return true;
}

async function cancelReports(request, env, data) {
  const user = await actor(request, env, true);
  const pole = poleNumber(data.pole);
  const note = clean(data.note, 500);
  if (!note) throw new HttpError(400, 'NOTE_REQUIRED', 'กรอกเหตุผลที่จะแสดงสาธารณะ');
  if (data.reportId !== undefined) {
    const reportId = data.reportId;
    if (typeof reportId !== 'string' || !/^[a-f0-9]{32}$/.test(reportId)) {
      throw new HttpError(400, 'INVALID_SELECTION', 'เลือกเรื่องแจ้งที่ต้องการยกเลิก');
    }
    const report = await one(env.DB, 'SELECT job_id FROM reports WHERE id=? AND pole=? AND status<2', reportId, pole);
    if (!report) throw new HttpError(409, 'STATUS_CHANGED', 'เรื่องแจ้งนี้ยกเลิกไม่ได้แล้ว กรุณาโหลดข้อมูลล่าสุด');
    const check = id();
    await commitWork(env, user, pole, data.workRevision, [
      env.DB.prepare(`INSERT INTO work_mutation_checks(operation_id,valid)
        VALUES(?, EXISTS(SELECT 1 FROM reports WHERE id=? AND pole=? AND status<2))`).bind(check, reportId, pole),
      env.DB.prepare('UPDATE reports SET status=3,public_note=? WHERE id=? AND pole=? AND status<2').bind(note, reportId, pole),
      env.DB.prepare(`UPDATE jobs SET status=3,public_note=? WHERE id=? AND pole=? AND status=1
        AND NOT EXISTS(SELECT 1 FROM reports WHERE job_id=jobs.id AND status=1)`).bind(note, report.job_id, pole),
      env.DB.prepare('DELETE FROM work_mutation_checks WHERE operation_id=?').bind(check)
    ]);
    await audit(env.DB, user.username, 'cancel_report', reportId);
    return true;
  }
  await commitWork(env, user, pole, data.workRevision, [
    env.DB.prepare('UPDATE reports SET status=3,public_note=? WHERE pole=? AND status<2').bind(note, pole),
    env.DB.prepare('UPDATE jobs SET status=3,public_note=? WHERE pole=? AND status=1').bind(note, pole)
  ]);
  await audit(env.DB, user.username, 'cancel', pole);
  return true;
}

async function editHistory(request, env, jobId, data) {
  const user = await actor(request, env, true);
  const cause = clean(data.cause, 100);
  const detail = clean(data.causeDetail, 500);
  if (!CAUSES.includes(cause) || (cause === 'อื่น ๆ' && !detail)) throw new HttpError(400, 'CAUSE_REQUIRED', 'เลือกสาเหตุที่ตรวจพบ');
  const job = await one(env.DB, 'SELECT id,pole FROM jobs WHERE id=? AND status=2', jobId);
  if (!job) throw new HttpError(404, 'NOT_FOUND', 'ไม่พบประวัติซ่อม');
  await commitWork(env, user, job.pole, data.workRevision, [env.DB.prepare('UPDATE jobs SET cause=?,cause_detail=?,public_note=? WHERE id=?').bind(cause, detail, clean(data.note, 500), jobId)]);
  await audit(env.DB, user.username, 'correct_repair_history', jobId);
  return true;
}

export const internals = { clean, contact, poleNumber, decodePhoto, publicReport, equalHex, passwordHash };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
        return await asset(request, env);
      }
      if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/media/')) return await asset(request, env);
      if (request.method !== 'GET' && request.method !== 'HEAD') assertOrigin(request);
      if (request.method === 'POST' && url.pathname === '/api/line/webhook') return ok(await receiveLineWebhook(request,env));
      if (url.pathname.startsWith('/api/chat/')) {
        if (request.method === 'POST') { const staff=await actor(request, env); await throttle(request, env, `chat-${staff.id}`, 120, 60_000); }
        const result=await chatRoute(request, env, {actor,one,all,run,HttpError,commitWork,id,body,poleNumber,decodePhoto,sessionHash:()=>sha256(cookieValue(request,COOKIE))});
        return result instanceof Response?result:ok(result);
      }
      if (url.pathname.startsWith('/api/jobs/') || url.pathname.startsWith('/api/notifications/')) {
        const staff = await actor(request, env);
        if (staff.role !== 'technician') throw new HttpError(403, 'FORBIDDEN', 'ใช้เส้นทางผู้ดูแลสำหรับบัญชีผู้ดูแล');
      }
      if (request.method === 'GET' && url.pathname === '/api/health') return ok(await health(env));
      if (request.method === 'GET' && url.pathname === '/api/poles/check') return ok(await checkPole(env, url.searchParams.get('pole')));
      if (request.method === 'GET' && /^\/api\/poles\/T\d{4}\/history$/.test(url.pathname)) return ok(await poleHistory(env, url.pathname.split('/')[3]));
      if (request.method === 'GET' && url.pathname === '/api/reports') return ok(await board(env, url.searchParams));
      if (request.method === 'GET' && /^\/api\/reports\/[a-f0-9]{32}$/.test(url.pathname)) return ok(await detail(env, url.pathname.split('/')[3]));
      if (request.method === 'GET' && /^\/media\/[a-f0-9]{32}\/(before|after)$/.test(url.pathname)) return await media(env, url.pathname.split('/')[2], url.pathname.split('/')[3]);
      if (request.method === 'POST' && url.pathname === '/api/reports') {
        await throttle(request, env, 'report', 10, 3600_000);
        const created=await createReport(env, await body(request));
        if (!created.duplicate && env.LINE_CHANNEL_ACCESS_TOKEN && ctx?.waitUntil) {
          ctx.waitUntil(notifyLineNewReport(env,created.id,request.url).catch(error=>console.error('LINE report alert failed',error.code||'UNKNOWN')));
        }
        return ok(created,201);
      }
      if (request.method === 'POST' && (url.pathname === '/api/auth/login' || url.pathname === '/api/admin/auth/login')) {
        const data=await body(request),expectedRole=url.pathname.startsWith('/api/admin/')?'admin':'technician';
        const connected=!!(env.GMAIL_CLIENT_ID&&env.GMAIL_CLIENT_SECRET&&env.GMAIL_SENDER&&await one(env.DB,'SELECT id FROM gmail_oauth_tokens WHERE id=1'));
        if(connected){const user=await one(env.DB,'SELECT id FROM users WHERE username=? AND role=? AND active=1',clean(data.username,80).toLowerCase(),expectedRole);const mfa=user?await one(env.DB,'SELECT enabled FROM mfa_accounts WHERE user_id=?',user.id):null;if(!mfa?.enabled)throw new HttpError(410,'EMAIL_OTP_REQUIRED','เข้าสู่ระบบด้วย OTP ทางอีเมล');}
        return await login(request,env,data,expectedRole);
      }
      if(request.method==='POST'&&url.pathname==='/api/admin/auth/gmail/start')return await gmailOAuthStart(request,env);
      if(request.method==='GET'&&url.pathname==='/api/admin/auth/gmail/callback')return await gmailOAuthCallback(request,env);
      if(request.method==='GET'&&url.pathname==='/api/admin/gmail/status'){const admin=await actor(request,env,true);const link=await one(env.DB,'SELECT connected_by,connected_at FROM gmail_oauth_tokens WHERE id=1');return ok({connected:!!link,sender:env.GMAIL_SENDER||'',connectedAt:link?.connected_at||null,connectedBy:link?.connected_by||admin.username,oauthConfigured:!!(env.GMAIL_CLIENT_ID&&env.GMAIL_CLIENT_SECRET&&env.GMAIL_TOKEN_KEY&&env.GMAIL_SENDER)});}
      if(request.method==='POST'&&(url.pathname==='/api/auth/email-code'||url.pathname==='/api/admin/auth/email-code'))return await startEmailLogin(request,env,await body(request),url.pathname.startsWith('/api/admin/')?'admin':'technician');
      if(request.method==='POST'&&(url.pathname==='/api/auth/email-verify'||url.pathname==='/api/admin/auth/email-verify'))return await verifyEmailLogin(request,env,await body(request),url.pathname.startsWith('/api/admin/')?'admin':'technician');
      if (request.method === 'POST' && (url.pathname === '/api/auth/logout' || url.pathname === '/api/admin/auth/logout')) return await logout(request, env);
      if (request.method === 'POST' && (url.pathname === '/api/auth/change-password' || url.pathname === '/api/admin/auth/change-password')) return ok(await changePassword(request, env, await body(request), url.pathname.startsWith('/api/admin/') ? 'admin' : 'technician'));
      if (request.method === 'POST' && (url.pathname === '/api/auth/register' || url.pathname === '/api/admin/auth/register')) {
        await throttle(request, env, 'register', 3, 3600_000);
        return ok(await register(env, await body(request), url.pathname.startsWith('/api/admin/') ? 'admin' : 'technician'), 201);
      }
      if (request.method === 'POST' && /^\/api\/(admin\/)?auth\/mfa\/(setup|enable|verify)$/.test(url.pathname)) {
        const verifying=url.pathname.endsWith('/verify');
        const user=await actor(request,env,false,verifying,verifying,true);
        const expected=url.pathname.startsWith('/api/admin/')?'admin':'technician';
        if(user.role!==expected)throw new HttpError(403,'FORBIDDEN','ไม่มีสิทธิ์ใช้ทางเข้านี้');
        await mfaLimit(env,user);
        const data=await body(request),sessionHash=await sha256(cookieValue(request,COOKIE));
        const helpers={one,run,passwordHash,equalHex};
        if(url.pathname.endsWith('/setup'))return ok(await mfaSetup(env,user,String(data.password||''),helpers));
        if(url.pathname.endsWith('/enable')){const result=await mfaEnable(env,user,clean(data.token,32),sessionHash,helpers);await audit(env.DB,user.username,'enable_authenticator',user.id);return ok(result);}
        const result=await mfaVerify(env,user,clean(data.token,32).toLowerCase(),sessionHash,helpers);await audit(env.DB,user.username,'verify_authenticator',user.id);return ok(result);
      }
      if (request.method === 'GET' && (url.pathname === '/api/auth/me' || url.pathname === '/api/admin/auth/me')) {
        let u;
        try {
          u = await actor(request, env, false, true, true, true);
        } catch (error) {
          if (error.code !== 'LOGIN_REQUIRED') throw error;
          if (loginDevice(request)) {
            await checkLoginLock(env, await loginDeviceKey(request, env));
            throw error;
          }
          const response = fail(error);
          response.headers.append('set-cookie', `${DEVICE_COOKIE}=${id()}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`);
          return response;
        }
        if (u.role !== (url.pathname.startsWith('/api/admin/') ? 'admin' : 'technician')) throw new HttpError(403, 'FORBIDDEN', 'ไม่มีสิทธิ์ใช้ทางเข้านี้');
        return ok({ id: u.id, username: u.username, name: u.display_name, role: u.role, mustChangePassword: !!u.must_change_password, mfaRequired:!!u.mfa_enabled&&!u.mfa_verified, mfaEnabled:!!u.mfa_enabled, mfaSetupRequired:env.MFA_ENFORCE==='true'&&!u.mfa_enabled&&!u.mfa_verified });
      }
      if (request.method === 'GET' && /^\/api\/staff\/poles\/T\d{4}$/.test(url.pathname)) return ok(await staffPoleDetail(request, env, url.pathname.split('/')[4], url.searchParams.get('page')));
      if (request.method === 'GET' && url.pathname === '/api/workspace') return ok(await workspace(request, env, 'technician'));
      if (request.method === 'GET' && url.pathname === '/api/admin/workspace') return ok(await workspace(request, env, 'admin'));
      if (request.method === 'GET' && url.pathname === '/api/display-settings') { await actor(request,env); return ok(await readDisplaySettings(env)); }
      if (request.method === 'POST' && url.pathname === '/api/admin/display-settings') return ok(await updateDisplaySettings(request,env));
      if (request.method === 'GET' && url.pathname === '/api/admin/line') { await actor(request,env,true); return ok(await lineStatus(request,env)); }
      if (request.method === 'POST' && url.pathname === '/api/admin/line/select') {
        await actor(request,env,true);
        const data=await body(request);
        if (!Object.hasOwn(data,'groupId')) throw new HttpError(400,'INVALID_GROUP','เลือกกลุ่ม LINE จากรายการที่พบ');
        return ok(await selectLineGroup(env,data.groupId));
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/line/test') {
        const user=await actor(request,env,true);
        await throttle(request,env,`line-test-${user.id}`,3,3600_000);
        return ok(await pushLineText(env,'✅ ทดสอบแจ้งเตือน LightFix สำเร็จ'));
      }
      if (request.method === 'POST' && url.pathname === '/api/jobs/start') return ok(await startJob(request, env, await body(request)), 201);
      if (request.method === 'POST' && url.pathname === '/api/admin/jobs/start') return ok(await startJob(request, env, await body(request)), 201);
      if (request.method === 'POST' && /^\/api\/jobs\/[a-f0-9]{32}\/finish$/.test(url.pathname)) return ok(await finishJob(request, env, url.pathname.split('/')[3], await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/jobs\/[a-f0-9]{32}\/finish$/.test(url.pathname)) return ok(await finishJob(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && /^\/api\/jobs\/[a-f0-9]{32}\/note$/.test(url.pathname)) return ok(await saveNote(request, env, url.pathname.split('/')[3], await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/jobs\/[a-f0-9]{32}\/note$/.test(url.pathname)) return ok(await saveNote(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && /^\/api\/notifications\/[a-f0-9]{32}\/read$/.test(url.pathname)) return ok(await readNotification(request, env, url.pathname.split('/')[3]));
      if (request.method === 'POST' && /^\/api\/admin\/notifications\/[a-f0-9]{32}\/read$/.test(url.pathname)) return ok(await readNotification(request, env, url.pathname.split('/')[4]));
      if (request.method === 'POST' && url.pathname === '/api/admin/poles/batch') return ok(await createPolesBatch(request, env, await body(request)), 201);
      if (request.method === 'POST' && url.pathname === '/api/admin/poles') return ok(await upsertPole(request, env, await body(request)));
      if (request.method === 'DELETE' && /^\/api\/admin\/poles\/T\d{4}$/.test(url.pathname)) return ok(await deletePole(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && url.pathname === '/api/admin/assign') return ok(await assign(request, env, await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/registrations\/[a-f0-9]{32}\/review$/.test(url.pathname)) return ok(await reviewRegistration(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/users\/[a-f0-9]{32}$/.test(url.pathname)) return ok(await updateUser(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && url.pathname === '/api/admin/users') return ok(await createUser(request, env, await body(request)), 201);
      if (request.method === 'DELETE' && /^\/api\/admin\/users\/[a-f0-9]{32}$/.test(url.pathname)) return ok(await deleteUser(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/users\/[a-f0-9]{32}\/reset-password$/.test(url.pathname)) return ok(await resetPassword(request, env, url.pathname.split('/')[4]));
      if (request.method === 'POST' && /^\/api\/admin\/users\/[a-f0-9]{32}\/reset-authenticator$/.test(url.pathname)) return ok(await resetAuthenticator(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && url.pathname === '/api/admin/notifications') return ok(await notify(request, env, await body(request)));
      if (request.method === 'POST' && url.pathname === '/api/admin/cancel') return ok(await cancelReports(request, env, await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/reports\/[a-f0-9]{32}\/photo-privacy$/.test(url.pathname)) return ok(await setPhotoPrivacy(request, env, url.pathname.split('/')[4], await body(request)));
      if (request.method === 'POST' && /^\/api\/admin\/history\/[a-f0-9]{32}$/.test(url.pathname)) return ok(await editHistory(request, env, url.pathname.split('/')[4], await body(request)));
      throw new HttpError(404, 'NOT_FOUND', 'ไม่พบหน้าที่ต้องการ');
    } catch (e) {
      if (!e.status) console.error(e);
      return fail(e);
    }
  }
};

