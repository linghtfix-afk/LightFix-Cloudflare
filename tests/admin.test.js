import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixture } from './helpers/chat-fixture.js';
import { parsePoleList } from '../public/pole-numbers.js';

const adminId = 'a'.repeat(32);
const technicianId = 'b'.repeat(32);
const adminToken = '1'.repeat(64);
const technicianToken = '2'.repeat(64);
const hash = value => createHash('sha256').update(value).digest('hex');

test('admin creates several numbered poles in one atomic request without replacing existing poles', async () => {
  const { sqlite, request } = fixture();
  const parsed = parsePoleList('3, 004\nT5');
  assert.deepEqual(parsed.poles, ['T0003', 'T0004', 'T0005']);
  assert.deepEqual(parsed.invalid, []);
  const created = await request('/api/admin/poles/batch', 'POST', { poles: parsed.poles });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.count, 3);
  assert.deepEqual(sqlite.prepare("SELECT pole FROM poles WHERE pole >= 'T0003' ORDER BY pole").all().map(row => row.pole), parsed.poles);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM pole_work_state WHERE pole >= 'T0003'").get().total, 3);
  assert.equal((await request('/api/admin/poles/batch', 'POST', { poles: ['6', 'T0006'] })).body.error, 'DUPLICATE_POLES');
  assert.equal((await request('/api/admin/poles/batch', 'POST', { poles: ['T0007', 'bad'] })).body.error, 'INVALID_POLE');
  assert.equal((await request('/api/admin/poles/batch', 'POST', { poles: ['T0001', 'T0007'] })).body.error, 'POLE_EXISTS');
  assert.equal((await request('/api/admin/poles/batch', 'POST', { poles: ['8'] }, technicianToken)).status, 403);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM poles WHERE pole >= 'T0006'").get().total, 0);
  assert.equal(sqlite.prepare("SELECT location FROM poles WHERE pole = 'T0001'").get().location, 'ไม่มีประวัติ');
  sqlite.close();
});

test('photo names identify poles and keep multiple reports and repair rounds separate', async () => {
  const { sqlite, request, photos } = fixture();
  const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const create = async suffix => {
    const result = await request('/api/reports', 'POST', { pole: 'T0001', symptom: 'ไฟไม่ติด', contactType: 'none', photo, requestId: `photo-naming-test-request-${suffix}` });
    assert.equal(result.status, 201); return result.body.data.id;
  };
  const finish = async reportIds => {
    const started = await request('/api/admin/jobs/start', 'POST', { pole: 'T0001', reportIds, workRevision:sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0001').revision });
    assert.equal(started.status, 201);
    const result = await request(`/api/admin/jobs/${started.body.data.id}/finish`, 'POST', { cause: 'หลอดไฟหมดอายุ', photo, workRevision:sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0001').revision });
    assert.equal(result.status, 200);
  };
  const ids = [await create('one'), await create('two')];
  const oldKeys = [...photos.keys()];
  assert.equal(oldKeys.length, 2);
  assert.ok(oldKeys.every(key => key.startsWith('unrepaired/T0001/') && key.endsWith('/unrepaired-T0001.png')));
  await finish(ids);
  assert.equal(photos.size, 3);
  assert.ok(oldKeys.every(key => !photos.has(key)));
  assert.ok([...photos.keys()].every(key => key.startsWith('repaired/T0001/') && key.endsWith('/T0001.png')));
  for (const row of sqlite.prepare('SELECT before_photo_key FROM reports WHERE pole=?').all('T0001')) assert.ok(photos.has(row.before_photo_key));
  const firstRound = [...photos.keys()];
  await finish([await create('three')]);
  assert.ok(firstRound.every(key => photos.has(key)));
  assert.equal(photos.size, 5);
  sqlite.close();
});

test('report without callback stores explicit tracking preference in existing schema', async () => {
  const { sqlite, request } = fixture();
  const response = await request('/api/reports', 'POST', { pole: 'T0001', symptom: 'ไฟไม่ติด', contactType: 'none', contactValue: '', requestId: 'test-request-without-contact-2026' });
  assert.equal(response.status, 201);
  const row = sqlite.prepare('SELECT contact_type,contact_value FROM reports WHERE id=?').get(response.body.data.id);
  assert.equal(row.contact_type, 'name');
  assert.equal(row.contact_value, 'ติดตามผ่านลิงก์ (ไม่ขอรับการติดต่อกลับ)');
  sqlite.close();
});

test('registration rejects passwords beyond the same limit as password changes', async () => {
  const {sqlite,request}=fixture();
  const response=await request('/api/auth/register','POST',{username:'new-tech',name:'ช่างใหม่',role:'technician',contact:'ติดต่อผู้ดูแล',password:'x'.repeat(201)});
  assert.equal(response.status,400);assert.equal(response.body.error,'INVALID_REGISTRATION');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM users WHERE username=?').get('new-tech').n,0);
  sqlite.close();
});

test('concurrent assignments and claims accept one revision and reject the other', async () => {
  const { sqlite, request } = fixture();
  const revision = () => sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0002').revision;
  const data = { pole:'T0002', reportIds:['c'.repeat(32)], technicianId, instructions:'ตรวจบริเวณทางเข้าตลาด',dueAt:Date.now()+86400000, workRevision:revision() };
  const assigned = await Promise.all([request('/api/admin/assign','POST',data), request('/api/admin/assign','POST',data)]);
  assert.deepEqual(assigned.map(result=>result.status).sort(),[200,409]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM work_mutation_checks').get().n,0);
  const claim = { pole:'T0002', reportIds:data.reportIds, workRevision:revision() };
  const started = await Promise.all([request('/api/jobs/start','POST',claim,technicianToken),request('/api/jobs/start','POST',claim,technicianToken)]);
  assert.deepEqual(started.map(result=>result.status).sort(),[201,409]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM jobs WHERE status=1').get().n,1);
  assert.equal(sqlite.prepare('SELECT instructions FROM jobs WHERE status=1').get().instructions,data.instructions);
  assert.equal(sqlite.prepare('SELECT due_at FROM jobs WHERE status=1').get().due_at,data.dueAt);
  const stale = await request('/api/admin/assign','POST',data);
  assert.equal(stale.status,409);
  const view = await request('/api/workspace','GET',undefined,technicianToken);
  assert.equal(view.status,200);
  assert.equal(view.body.data.jobs.length,1);
  sqlite.close();
});

test('technician can receive one report, add another to the same repair, and leave the last waiting', async () => {
  const { sqlite, request } = fixture();
  const ids=[];
  for (let index=0;index<3;index++) {
    const result=await request('/api/reports','POST',{pole:'T0001',symptom:'ไฟไม่ติด',contactType:'none',requestId:`receive-one-report-${index}-request-2026`});
    assert.equal(result.status,201);
    ids.push(result.body.data.id);
  }
  const revision=()=>sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0001').revision;
  const receive=reportIds=>request('/api/jobs/start','POST',{pole:'T0001',reportIds,workRevision:revision()},technicianToken);
  const first=await receive([ids[0]]);
  assert.equal(first.status,201);
  assert.deepEqual(sqlite.prepare('SELECT status,COUNT(*) AS count FROM reports WHERE pole=? GROUP BY status ORDER BY status').all('T0001').map(row=>[row.status,row.count]),[[0,2],[1,1]]);
  const otherId='e'.repeat(32),otherToken='3'.repeat(64);
  sqlite.prepare(`INSERT INTO users(id,username,display_name,role,password_hash,salt,iterations,active,created_at) VALUES(?,?,?,'technician','unused','unused',100000,1,1)`).run(otherId,'othertech','ช่างอีกคน');
  sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(otherToken),otherId,Date.now()+60000,Date.now());
  const denied=await request('/api/jobs/start','POST',{pole:'T0001',reportIds:[ids[1]],workRevision:revision()},otherToken);
  assert.equal(denied.status,403);
  assert.equal(sqlite.prepare('SELECT status FROM reports WHERE id=?').get(ids[1]).status,0);
  const second=await receive([ids[1]]);
  assert.equal(second.status,201);
  assert.equal(second.body.data.id,first.body.data.id);
  assert.deepEqual(sqlite.prepare('SELECT status,COUNT(*) AS count FROM reports WHERE pole=? GROUP BY status ORDER BY status').all('T0001').map(row=>[row.status,row.count]),[[0,1],[1,2]]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM jobs WHERE pole=? AND status=1').get('T0001').count,1);
  const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const finished=await request(`/api/jobs/${first.body.data.id}/finish`,'POST',{cause:'หลอดไฟหมดอายุ',photo,workRevision:revision()},technicianToken);
  assert.equal(finished.status,200);
  assert.deepEqual(sqlite.prepare('SELECT status,COUNT(*) AS count FROM reports WHERE pole=? GROUP BY status ORDER BY status').all('T0001').map(row=>[row.status,row.count]),[[0,1],[2,2]]);
  sqlite.close();
});

test('only staff can cancel pending and active reports for a pole with a public reason', async () => {
  const { sqlite, request } = fixture();
  const pole = 'T0002', activeReport = 'c'.repeat(32);
  const started = await request('/api/jobs/start','POST',{pole,reportIds:[activeReport],workRevision:0},technicianToken);
  assert.equal(started.status,201);
  const incoming = await request('/api/reports','POST',{
    pole, symptom:'ไฟไม่ติด', contactType:'none', requestId:'cancel-active-and-pending-2026'
  });
  assert.equal(incoming.status,201);
  const data = {pole, workRevision:2, note:'   '};
  const empty = await request('/api/admin/cancel','POST',data,adminToken);
  assert.equal(empty.body.error,'NOTE_REQUIRED');
  data.note = 'แจ้งผิดหมายเลขเสา';
  const denied = await request('/api/admin/cancel','POST',data,technicianToken);
  assert.equal(denied.status,403);
  const accepted = await request('/api/admin/cancel','POST',data,adminToken);
  assert.equal(accepted.status,200);
  for (const id of [activeReport,incoming.body.data.id]) {
    const detail = await request(`/api/reports/${id}`);
    assert.equal(detail.body.data.status,3);
    assert.equal(detail.body.data.note,data.note);
  }
  assert.equal(sqlite.prepare('SELECT status FROM jobs WHERE id=?').get(started.body.data.id).status,3);
  sqlite.close();
});

test('canceling individual reports preserves their siblings and closes an empty repair', async () => {
  const { sqlite, request } = fixture();
  const pole = 'T0002', original = 'c'.repeat(32);
  const revision = () => sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get(pole).revision;
  const submit = suffix => request('/api/reports','POST',{
    pole, symptom:'ไฟไม่ติด', contactType:'none', requestId:`cancel-one-report-${suffix}-2026`
  });
  const claim = reportIds => request('/api/jobs/start','POST',{pole,reportIds,workRevision:revision()},technicianToken);
  const cancel = (reportId,note) => request('/api/admin/cancel','POST',{pole,reportId,note,workRevision:revision()},adminToken);
  const detail = async id => (await request(`/api/reports/${id}`)).body.data;
  const a = (await submit('a')).body.data.id;
  const b = (await submit('b')).body.data.id;
  const started = await claim([original,a]);
  assert.equal(started.status,201);
  assert.equal((await cancel(b,'  ')).body.error,'NOTE_REQUIRED');
  assert.equal((await cancel(b,'แจ้งซ้ำ')).status,200);
  assert.equal((await detail(b)).status,3);
  assert.equal((await detail(a)).status,1);
  assert.equal((await cancel(a,'ข้อมูลซ้ำ')).status,200);
  assert.equal((await detail(original)).status,1);
  assert.equal(sqlite.prepare('SELECT status FROM jobs WHERE id=?').get(started.body.data.id).status,1);
  assert.equal((await cancel(original,'ไม่ใช่เสาที่เสีย')).status,200);
  assert.equal(sqlite.prepare('SELECT status FROM jobs WHERE id=?').get(started.body.data.id).status,3);
  assert.equal((await detail(a)).note,'ข้อมูลซ้ำ');
  assert.equal((await detail(original)).note,'ไม่ใช่เสาที่เสีย');
  assert.equal((await cancel(a,'ลองยกเลิกอีกครั้ง')).status,409);
  sqlite.close();
});

test('new reports for a pole under repair stay in the receive queue until claimed', async () => {
  const { sqlite, request } = fixture();
  const pole = 'T0001';
  const revision = () => sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get(pole).revision;
  const submit = index => request('/api/reports','POST',{
    pole, symptom:'ไฟไม่ติด', contactType:'none', requestId:`repair-then-report-${index}-2026`
  });
  const receive = reportIds => request('/api/jobs/start','POST',{pole,reportIds,workRevision:revision()},technicianToken);
  const original = await Promise.all([0,1,2].map(submit));
  original.forEach(result => assert.equal(result.status,201));
  const active = await receive(original.map(result => result.body.data.id));
  assert.equal(active.status,201);
  const incoming = await submit(3);
  assert.equal(incoming.status,201);
  const id = incoming.body.data.id;
  const list = await request('/api/workspace','GET',undefined,technicianToken);
  const waiting = list.body.data.reports.find(report => report.id===id);
  assert.equal(waiting.status,0);
  assert.equal(waiting.jobId,null);
  assert.equal(waiting.assignedId,null);
  assert.equal(list.body.data.reports.filter(report=>report.jobId===active.body.data.id).length,3);
  const accepted = await receive([id]);
  assert.equal(accepted.status,201);
  assert.equal(accepted.body.data.id,active.body.data.id);
  assert.equal(sqlite.prepare('SELECT status FROM reports WHERE id=?').get(id).status,1);
  sqlite.close();
});

test('receiving all remaining reports after one joins the existing job', async () => {
  const { sqlite, request } = fixture();
  const ids=[];
  for (let index=0;index<3;index++) {
    const result=await request('/api/reports','POST',{pole:'T0001',symptom:'ไฟไม่ติด',contactType:'none',requestId:`receive-rest-${index}-request-2026`});
    ids.push(result.body.data.id);
  }
  const revision=()=>sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0001').revision;
  const first=await request('/api/jobs/start','POST',{pole:'T0001',reportIds:[ids[0]],workRevision:revision()},technicianToken);
  assert.equal(first.status,201);
  const rest=await request('/api/jobs/start','POST',{pole:'T0001',reportIds:ids.slice(1),workRevision:revision()},technicianToken);
  assert.equal(rest.status,201);
  assert.equal(rest.body.data.id,first.body.data.id);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM reports WHERE pole=? AND status=0').get('T0001').count,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM reports WHERE job_id=? AND status=1').get(first.body.data.id).count,3);
  sqlite.close();
});

test('simultaneous public reports cannot exceed the selectable pole group size', async () => {
  const { sqlite, request } = fixture();
  const results = await Promise.all([0,1,2,3].map(index=>request('/api/reports','POST',{pole:'T0001',symptom:'ไฟไม่ติด',contactType:'none',requestId:`parallel-public-report-${index}`})));
  assert.deepEqual(results.map(result=>result.status).sort(),[201,201,201,409]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM reports WHERE pole=?').get('T0001').n,3);
  assert.equal(sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0001').revision,3);
  sqlite.close();
});

test('new reports stay waiting and invalidate an old repair snapshot', async () => {
  const { sqlite, request } = fixture();
  const started = await request('/api/jobs/start','POST',{pole:'T0002',reportIds:['c'.repeat(32)],workRevision:0},technicianToken);
  assert.equal(started.status,201);
  const snapshot = sqlite.prepare('SELECT revision FROM pole_work_state WHERE pole=?').get('T0002').revision;
  const added = await request('/api/reports','POST',{pole:'T0002',symptom:'ไฟสว่างน้อย',contactType:'none',requestId:'join-active-repair-request-2026'});
  assert.equal(added.status,201);
  const report = sqlite.prepare('SELECT status,job_id,assigned_user_id FROM reports WHERE id=?').get(added.body.data.id);
  assert.equal(report.status,0);
  assert.equal(report.job_id,null);
  assert.equal(report.assigned_user_id,null);
  const note = await request(`/api/jobs/${started.body.data.id}/note`,'POST',{note:'stale note',workRevision:snapshot},technicianToken);
  assert.equal(note.status,409);
  assert.equal(sqlite.prepare('SELECT public_note FROM jobs WHERE id=?').get(started.body.data.id).public_note,'');
  sqlite.close();
});

test('reassignment removes the previous technician right to edit active work', async () => {
  const { sqlite, request } = fixture();
  const started = await request('/api/jobs/start','POST',{pole:'T0002',reportIds:['c'.repeat(32)],workRevision:0},technicianToken);
  assert.equal(started.status,201);
  const nextId = 'f'.repeat(32);
  sqlite.prepare(`INSERT INTO users(id,username,display_name,role,password_hash,salt,iterations,active,created_at) VALUES(?,?,?,'technician','unused','unused',100000,1,1)`).run(nextId,'nexttech','ช่างคนใหม่');
  const assigned = await request('/api/admin/assign','POST',{pole:'T0002',reportIds:['c'.repeat(32)],technicianId:nextId,workRevision:1});
  assert.equal(assigned.status,200);
  const denied = await request(`/api/jobs/${started.body.data.id}/note`,'POST',{note:'must not overwrite',workRevision:2},technicianToken);
  assert.equal(denied.status,403);
  const view = await request('/api/workspace','GET',undefined,technicianToken);
  assert.equal(view.body.data.jobs.length,0);
  assert.equal(view.body.data.reports.length,0);
  sqlite.close();
});

test('only an admin can delete an unused pole, and confirmation is required', async () => {
  const { sqlite, request } = fixture();
  assert.equal((await request('/api/admin/poles/T0001', 'DELETE', { confirm: 'T0001' }, technicianToken)).status, 403);
  assert.equal((await request('/api/admin/poles/T0001', 'DELETE', { confirm: 'wrong' })).status, 400);
  assert.equal((await request('/api/admin/poles/T0001', 'DELETE', { confirm: 'T0001' })).status, 200);
  assert.equal(sqlite.prepare('SELECT pole FROM poles WHERE pole=?').get('T0001'), undefined);
  assert.equal((await request('/api/admin/poles/T0002', 'DELETE', { confirm: 'T0002' })).body.error, 'POLE_HAS_HISTORY');
  assert.ok(sqlite.prepare('SELECT pole FROM poles WHERE pole=?').get('T0002'));
  sqlite.close();
});

test('admin can create and delete an unused account while assigned work stays protected', async () => {
  const { sqlite, request } = fixture();
  assert.equal((await request('/api/admin/users', 'POST', { username: 'blocked', name: 'ช่าง', role: 'technician' }, technicianToken)).status, 403);
  const created = await request('/api/admin/users', 'POST', { username: 'newtech', name: 'ช่างใหม่', role: 'technician' });
  assert.equal(created.status, 201);
  assert.ok(created.body.data.temporaryPassword.length >= 20);
  const newId = created.body.data.id;
  const account = sqlite.prepare('SELECT active,must_change_password FROM users WHERE id=?').get(newId);
  assert.equal(account.active, 1);
  assert.equal(account.must_change_password, 1);
  assert.equal((await request('/api/admin/users', 'POST', { username: 'newtech', name: 'ซ้ำ', role: 'technician' })).status, 409);
  assert.equal((await request(`/api/admin/users/${adminId}`, 'DELETE', { confirm: 'admin' })).body.error, 'SELF_DELETE');
  assert.equal((await request(`/api/admin/users/${technicianId}`, 'DELETE', { confirm: 'technician' })).body.error, 'USER_HAS_HISTORY');
  assert.equal((await request(`/api/admin/users/${newId}`, 'DELETE', { confirm: 'wrong' })).status, 400);
  sqlite.prepare(`INSERT INTO registrations(id,user_id,requested_role,status,requested_at) VALUES(?,?,'technician','pending',?)`).run('e'.repeat(32), newId, 3);
  sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash('3'.repeat(64)), newId, Date.now() + 60000, Date.now());
  assert.equal((await request(`/api/admin/users/${newId}`, 'DELETE', { confirm: 'newtech' })).status, 200);
  assert.equal(sqlite.prepare('SELECT id FROM users WHERE id=?').get(newId), undefined);
  assert.equal(sqlite.prepare('SELECT id FROM registrations WHERE user_id=?').get(newId), undefined);
  assert.equal(sqlite.prepare('SELECT user_id FROM sessions WHERE user_id=?').get(newId), undefined);
  assert.ok(sqlite.prepare('SELECT id FROM users WHERE id=?').get(technicianId));
  sqlite.close();
});

test('pole dossier counts repairs separately from complaints, excludes canceled symptoms, and pages full history', async () => {
  const {sqlite,request}=fixture();
  const job='e'.repeat(32);
  sqlite.prepare(`INSERT INTO jobs(id,pole,status,started_at,completed_at,cause,technician_id) VALUES(?,?,2,1000,3601000,?,?)`).run(job,'T0002','หลอดไฟหมดอายุ',technicianId);
  sqlite.prepare('UPDATE reports SET job_id=?,status=2 WHERE pole=?').run(job,'T0002');
  const insert=sqlite.prepare(`INSERT INTO reports(id,pole,symptom,contact_type,contact_value,status,created_at,request_id) VALUES(?,?,?,'phone','private',?,?,?)`);
  for(let i=0;i<24;i++) insert.run(i.toString(16).padStart(32,'0'),'T0002',i<22?'ไฟไม่ติด':'ยกเลิกทดสอบ',i<22?2:3,i+10,`request-${i}`);
  for(const token of [adminToken,technicianToken]) {
    const res=await request('/api/staff/poles/T0002','GET',undefined,token);
    assert.equal(res.status,200);
    const d=res.body.data;
    assert.equal(d.repairs.completed,1);
    assert.equal(d.repairs.average_duration_ms,3600000);
    assert.equal(d.reports.total,25);
    assert.equal(d.symptoms[0].count,23);
    assert.equal(d.symptoms.some(x=>x.label==='ยกเลิกทดสอบ'),false);
    assert.equal(d.complaints.length,20);
    assert.equal(JSON.stringify(d).includes('private'),false);
    assert.equal(d.jobs[0].technician_name,'ช่าง');
  }
  const page=await request('/api/staff/poles/T0002?page=2');
  assert.equal(page.body.data.complaints.length,5);
  const empty=await request('/api/staff/poles/T0001');
  assert.equal(empty.body.data.repairs.completed,0);
  assert.equal(empty.body.data.repairs.average_duration_ms,null);
  const denied=await request('/api/staff/poles/T0002','GET',undefined,'invalid');
  assert.equal(denied.status,401);
  assert.equal((await request('/api/staff/poles/T9999')).status,404);
});
