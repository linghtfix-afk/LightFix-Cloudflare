import {profileEditor,avatarMarkup} from './chat-profile.js';
import { mountChat } from './chat.js';
import { mountPresence } from './staff-presence.js';
import { syncMobilePicker } from './mobile-picker.js';
import { groupReports, groupQueueReports, reportCards, readFilters, queueReports } from './workflow.js';
import { overviewCard, cancelWorkButton, reporterContact } from './overview-card.js';
import { submitStaffForm, readWorkDraft, saveWorkDraft } from './staff-forms.js';
import { $, control, esc, date, badge, api, post, shell, toast, showError, photoData, MAX_REPAIR_PHOTO_MB, repairPhotoSize, enhancePasswordFields, reveal, settle, skeleton, mapLocationMarkup } from './shared.js';
import { uiIcon } from './ui-icons.js';
import { parsePoleList } from './pole-numbers.js';

let stopChat = () => {};
let previousChatTab = '';
let stopPresence;
let workspaceProfile;
let settingsPoll;
const cardsForDisplay = groups => reportCards(groups,!state.data?.displaySettings?.groupReports);
const state = { role: '', tab: 'overview', data: null };
const roleLabel = role => role === 'admin' ? 'เจ้าหน้าที่' : 'ช่างไฟฟ้า';
const base = () => state.role === 'admin' ? '/api/admin' : '/api';

function focusViewHeading() {
  const heading = $('#staff-root h1');
  if (!heading) return;
  window.scrollTo({top:0,behavior:'instant'});
  heading.tabIndex = -1;
  heading.focus({preventScroll:true});
}

export async function staffPage(role) {
  state.role = role; state.tab = role === 'technician' ? 'mywork' : 'overview';
  if (new URLSearchParams(location.search).get('view') === 'messages') state.tab = 'messages';
  document.title = `${roleLabel(role)} · LightFix`;
  shell(`<section class="shell page"><div id="staff-root">${skeleton('card', 'กำลังตรวจการเข้าสู่ระบบ')}</div></section>`, role);
  try {
    const me = await api(`${base()}/auth/me`);
    if (me.role !== role) return loginPage('บัญชีนี้ใช้กับพื้นที่อื่น กรุณาเข้าสู่ระบบให้ตรงบทบาท');
    if (me.mfaRequired) return mfaChallengePage(me);
    if (me.mustChangePassword) return changePasswordPage(me);
    if (me.mfaSetupRequired) return mfaEnrollmentPage();
    await loadWorkspace();
  } catch (error) {
    if (error.code === 'LOGIN_REQUIRED') loginPage();
    else if (error.code === 'LOGIN_LOCKED') loginPage(error.message);
    else if (error.code === 'FORBIDDEN') {
      const other = role === 'admin' ? 'technician' : 'admin';
      $('#staff-root').innerHTML = `<div class="login-wrap panel"><h1>บัญชีนี้อยู่ในพื้นที่${roleLabel(other)}</h1><p class="muted">เปิดพื้นที่ของบัญชีปัจจุบัน หรือออกจากระบบเพื่อใช้บัญชีอื่น</p><div class="actions"><a class="button primary" href="/${other}">ไปพื้นที่${roleLabel(other)}</a><button class="button outline" id="switch-account">ใช้บัญชีอื่น</button></div></div>`;
      $('#switch-account').addEventListener('click', async () => { await post(`${base()}/auth/logout`); loginPage(); });
    } else showError($('#staff-root'), error);
  }
}

function loginPage(message = '') {
  clearInterval(settingsPoll); settingsPoll=null;
  stopChat();
  workspaceProfile?.destroy();
  stopPresence?.();stopPresence=null;
  if ($('#site-nav.open')) $('.menu-toggle').click();
  $('#site-nav .mobile-staff-nav')?.remove();
  $('#staff-root').innerHTML = `<div class="login-wrap"><div class="panel"><h1>เข้าสู่พื้นที่${roleLabel(state.role)}</h1>
    <p class="muted">${state.role === 'admin' ? 'ใช้ชื่อผู้ใช้และรหัสผ่าน แล้วรับ OTP ทางอีเมลเพื่อจัดการเรื่องแจ้งและงานซ่อม' : 'ใช้ชื่อผู้ใช้และรหัสผ่าน แล้วรับ OTP ทางอีเมลเพื่อดูงานและอัปเดตการซ่อม'}</p>
    ${message ? `<div class="error-box" role="alert">${esc(message)}</div>` : ''}
    <form id="login-form"><div class="field"><label for="username">ชื่อผู้ใช้</label><input class="input" id="username" name="username" autocomplete="username" required></div>
    <div class="field"><label for="password">รหัสผ่าน</label><input class="input" id="password" name="password" type="password" autocomplete="current-password" required></div>
    <div id="login-error" class="field-error" role="alert"></div><button class="button primary" type="submit">เข้าสู่ระบบ</button></form>
    <button id="show-register" class="button ghost" type="button">ขอบัญชีใหม่</button>
    <details class="login-help"><summary>เข้าสู่ระบบไม่ได้?</summary><p>ตรวจสอบชื่อผู้ใช้และเลือกทางเข้าให้ตรงกับบทบาทของคุณ บัญชีใหม่ต้องรอเจ้าหน้าที่อนุมัติก่อน</p><p>หากลืมรหัสผ่าน ให้ติดต่อผู้ดูแล LightFix ของพื้นที่เพื่อขอรหัสชั่วคราว แล้วตั้งรหัสใหม่เมื่อเข้าสู่ระบบ</p><p>หากเป็นผู้ดูแลเพียงคนเดียว ให้เจ้าของระบบตรวจสอบบัญชีผ่านผู้ดูแล Cloudflare</p><a href="/${state.role === 'admin' ? 'technician' : 'admin'}">${state.role === 'admin' ? 'ไปทางเข้าสำหรับช่างไฟฟ้า' : 'ไปทางเข้าสำหรับเจ้าหน้าที่'}</a></details></div></div>`;
  enhancePasswordFields($('#login-form'));
  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button:not([type=button])');
    button.disabled = true; button.textContent = 'กำลังเข้าสู่ระบบ…'; $('#login-error').textContent = '';
    try {
      const creds={role:state.role,username:control(form,'username').value.trim(),password:control(form,'password').value};
      await post(`${base()}/auth/email-code`,creds);
      $('#staff-root').innerHTML=`<div class="login-wrap"><div class="panel"><h1>ยืนยันอีเมล</h1><p class="muted">กรอกรหัส 6 หลักที่ส่งไปยังอีเมลของบัญชีนี้ รหัสมีอายุ 5 นาที</p><form id="email-otp-form"><div class="field"><label for="email-otp-code">รหัส OTP</label><input id="email-otp-code" class="input" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" required></div><div class="field-error" id="email-otp-error" role="alert"></div><button class="button primary" type="submit">ยืนยันและเข้าสู่ระบบ</button></form><button class="button ghost" id="email-otp-back" type="button">กลับไปกรอกรหัสผ่าน</button></div></div>`;
      $('#email-otp-back').onclick=()=>loginPage();
      $('#email-otp-form').onsubmit=async ev=>{ev.preventDefault();const submit=ev.currentTarget.querySelector('button[type=submit]');submit.disabled=true;try{const result=await post(`${base()}/auth/email-verify`,{...creds,code:control(ev.currentTarget,'code').value});if(result.user.mustChangePassword)changePasswordPage(result.user);else await loadWorkspace();}catch(error){$('#email-otp-error').textContent=error.message;submit.disabled=false;}};
    } catch (error) {
      if(error.code==='EMAIL_UNAVAILABLE'||error.code==='GMAIL_TOKEN_INVALID'){
        try{const result=await post(`${base()}/auth/login`,{role:state.role,username:control(form,'username').value.trim(),password:control(form,'password').value});if(result.user.mfaRequired)mfaChallengePage(result.user);else if(result.user.mustChangePassword)changePasswordPage(result.user);else if(result.user.mfaSetupRequired)mfaEnrollmentPage();else await loadWorkspace();return;}catch(fallbackError){error=fallbackError;}
      }
      $('#login-error').textContent = error.message; button.disabled = false; button.textContent = 'เข้าสู่ระบบ';
    }
  });
  $('#show-register').addEventListener('click', registerPage);
  focusViewHeading();
}

function mfaChallengePage(me) {
  $('#staff-root').innerHTML=`<div class="login-wrap mfa-flow"><div class="panel"><p class="mfa-step">ขั้นตอนยืนยันบัญชี</p><h1>ยืนยันตัวตน</h1><p class="muted">เปิดแอป Authenticator แล้วกรอกรหัส 6 หลักที่แสดงอยู่ รหัสจะเปลี่ยนทุก 30 วินาที</p><form id="mfa-challenge"><div class="field"><label for="mfa-code">รหัสจากแอป Authenticator</label><input id="mfa-code" class="input mfa-code-input" name="token" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" aria-describedby="mfa-code-help" required><span id="mfa-code-help" class="field-note">กรอกตัวเลข 6 หลักโดยไม่ต้องเว้นวรรค</span></div><div class="field-error" data-error role="alert"></div><button class="button primary" type="submit">ยืนยันและเข้าสู่ระบบ</button></form><details class="mfa-recovery"><summary>เข้าแอปไม่ได้? ใช้รหัสสำรอง</summary><p class="muted">กรอกรหัสสำรองที่บันทึกไว้ รหัสนี้ใช้ได้ครั้งเดียว</p><label for="mfa-recovery-code">รหัสสำรอง</label><input id="mfa-recovery-code" class="input" autocomplete="off" spellcheck="false" placeholder="วางรหัสสำรอง"><button class="button outline" id="mfa-use-recovery" type="button">ใช้รหัสสำรอง</button></details><button class="button ghost" id="mfa-logout" type="button">กลับไปเข้าสู่ระบบ</button></div></div>`;
  $('#mfa-use-recovery').addEventListener('click',async event=>{const token=$('#mfa-recovery-code').value.trim();if(!token){$('#mfa-recovery-code').focus();return;}const button=event.currentTarget;button.disabled=true;try{await post(`${base()}/auth/mfa/verify`,{token});if(me.mustChangePassword)changePasswordPage(me);else await loadWorkspace();}catch(error){let message=$('#mfa-recovery-error');if(!message){message=document.createElement('p');message.id='mfa-recovery-error';message.className='field-error';message.setAttribute('role','alert');button.before(message);}message.textContent=error.message;}finally{button.disabled=false;}});
  $('#mfa-challenge').addEventListener('submit',event=>submitStaffForm(event,async form=>{await post(`${base()}/auth/mfa/verify`,{token:control(form,'token').value.trim()});if(me.mustChangePassword)changePasswordPage(me);else await loadWorkspace();},formError));
  $('#mfa-logout').addEventListener('click',async()=>{await post(`${base()}/auth/logout`);loginPage();});focusViewHeading();
}

function mfaEnrollmentPage() {
  $('#staff-root').innerHTML='<div class="login-wrap mfa-flow"><div class="panel"><p class="mfa-step">ปกป้องบัญชีของคุณ</p><h1>ตั้งค่า Authenticator</h1><p class="muted">เพิ่มการยืนยันอีกชั้นด้วยแอปบนมือถือ ใช้เวลาไม่นานและช่วยป้องกันการเข้าสู่ระบบโดยไม่ได้รับอนุญาต</p><ol class="mfa-steps"><li>เปิดแอป Authenticator บนมือถือ</li><li>สแกน QR ที่เราจะแสดงให้</li><li>กรอกรหัสจากแอปเพื่อยืนยัน</li><li>เก็บรหัสสำรองไว้เผื่อเปลี่ยนมือถือ</li></ol><button type="button" id="mfa-begin" class="button primary">เริ่มตั้งค่า</button><button type="button" id="mfa-leave" class="button ghost">ออกจากระบบ</button></div></div><dialog class="dialog mfa-dialog" id="task-dialog" aria-labelledby="dialog-title"></dialog>';
  $('#mfa-begin').onclick=mfaSetupDialog;
  $('#mfa-leave').onclick=async()=>{await post(`${base()}/auth/logout`);loginPage();};
  focusViewHeading();
}

function mfaSetupDialog() {
  const target=dialog(`<div class="mfa-password-view"><h2 id="dialog-title">ยืนยันรหัสผ่าน</h2><p class="mfa-password-intro">ก่อนตั้งค่า Authenticator กรุณายืนยันว่าเป็นเจ้าของบัญชี</p><form id="mfa-setup"><div class="field"><label for="mfa-password">รหัสผ่านบัญชี LightFix</label><input class="input" id="mfa-password" name="password" type="password" autocomplete="current-password" aria-describedby="mfa-password-help" required><span class="field-note" id="mfa-password-help">ใช้รหัสผ่านเดียวกับที่คุณใช้เข้าสู่ระบบ</span></div><div class="field-error" data-error role="alert"></div><div class="mfa-password-actions"><button class="button primary" type="submit">ดำเนินการต่อ</button><button type="button" class="button outline" data-close>ยกเลิก</button></div></form><p class="mfa-password-next">ขั้นตอนถัดไป: สแกน QR ด้วยแอป Authenticator</p></div>`);
  enhancePasswordFields(target.querySelector('#mfa-setup'));
  target.querySelector('form').addEventListener('submit',event=>submitStaffForm(event,async form=>{
    const setup=await post(`${base()}/auth/mfa/setup`,{password:control(form,'password').value});
    target.innerHTML=`<div class="mfa-setup-view"><h2 id="dialog-title">เพิ่มบัญชีใน Authenticator</h2><p class="mfa-intro">ทำตาม 2 ขั้นตอนเพื่อเปิดการยืนยันตัวตน</p><div class="mfa-setup-grid"><section class="mfa-scan"><h3>1. สแกน QR</h3><p>เปิดแอป Authenticator กดเพิ่มบัญชี แล้วเลือกสแกน QR</p><div class="mfa-qr"><img src="${esc(setup.qrData)}" alt="QR สำหรับเพิ่มบัญชี LightFix ในแอป Authenticator"></div><details class="mfa-recovery"><summary>สแกนไม่ได้? ใช้คีย์แทน</summary><p>เลือกเพิ่มบัญชีด้วยคีย์ และเลือกประเภทตามเวลา (TOTP)</p><p class="track-link number">${esc(setup.secret)}</p></details><p class="mfa-privacy">เก็บ QR และคีย์นี้เป็นความลับ</p></section><section class="mfa-confirm"><h3>2. ยืนยันรหัสจากแอป</h3><p>หลังเพิ่มบัญชีแล้ว ให้นำรหัส 6 หลักที่แสดงในแอปมากรอกด้านล่าง</p><form id="mfa-enable"><div class="field"><label for="mfa-first-code">รหัส 6 หลัก</label><input id="mfa-first-code" name="token" class="input mfa-code-input" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button class="button primary" type="submit">ยืนยันและเปิดใช้</button><button type="button" class="button outline" data-cancel>ยกเลิก</button></div></form></section></div></div>`;
    target.scrollTop=0;
    target.querySelector('[data-cancel]').addEventListener('click',()=>target.close());
    target.querySelector('form').addEventListener('submit',event=>submitStaffForm(event,async form=>{
      const result=await post(`${base()}/auth/mfa/enable`,{token:control(form,'token').value.trim()});
      target.innerHTML=`<div class="mfa-backup-view"><h2 id="dialog-title">บันทึกรหัสสำรอง</h2><p class="mfa-backup-intro">เก็บรหัสเหล่านี้ไว้ใช้เข้าสู่ระบบหากเปิดแอป Authenticator ไม่ได้</p><div class="mfa-backup-notice"><strong>หน้านี้แสดงรหัสเพียงครั้งเดียว</strong><span>แต่ละรหัสใช้ได้ครั้งเดียว เก็บไว้ในที่ปลอดภัยและอย่าส่งให้ผู้อื่น</span></div><h3>รหัสสำรอง ${result.recoveryCodes.length} รหัส</h3><ul class="mfa-backup-list">${result.recoveryCodes.map(code=>`<li><code>${esc(code)}</code></li>`).join('')}</ul><button type="button" class="button outline" id="mfa-copy-codes">คัดลอกรหัสทั้งหมด</button><p class="mfa-copy-status" role="status" aria-live="polite"></p><button type="button" class="button primary mfa-backup-finish" id="mfa-finished">บันทึกรหัสแล้ว ไปหน้างาน</button></div>`;
      target.scrollTop=0;
      target.querySelector('#mfa-copy-codes').addEventListener('click',async()=>{const status=target.querySelector('.mfa-copy-status');try{await navigator.clipboard.writeText(result.recoveryCodes.join('\n'));status.textContent='คัดลอกแล้ว นำไปเก็บไว้ในที่ปลอดภัย';}catch{status.textContent='คัดลอกไม่ได้ กรุณาเลือกรหัสแล้วคัดลอกด้วยตนเอง';}});
      target.querySelector('#mfa-finished').addEventListener('click',()=>{target.close();loadWorkspace();});
    },formError));
  },formError));
}

function registerPage() {
  $('#staff-root').innerHTML = `<div class="login-wrap"><div class="panel"><h1>ขอบัญชี${roleLabel(state.role)}</h1><p class="muted">เจ้าหน้าที่จะตรวจและอนุมัติคำขอก่อนเริ่มใช้งาน</p>
    <form id="register-form"><div class="field"><label for="register-name">ชื่อที่แสดง</label><input class="input" id="register-name" name="name" required maxlength="100"></div>
      <div class="field"><label for="register-username">ชื่อผู้ใช้</label><input class="input" id="register-username" name="username" required pattern="[a-zA-Z0-9._-]{3,40}" autocomplete="username"></div>
      <div class="field"><label for="register-email">อีเมลสำหรับรับรหัส OTP</label><input class="input" id="register-email" name="email" type="email" required maxlength="254" autocomplete="email"></div>
      <div class="field"><label for="register-contact">ช่องทางติดต่อสำหรับการอนุมัติ</label><input class="input" id="register-contact" name="contact" required maxlength="150"></div>
      <div class="field"><label for="register-password">รหัสผ่านใหม่</label><input class="input" id="register-password" name="password" type="password" required minlength="12" maxlength="200" autocomplete="new-password"><span class="field-note">อย่างน้อย 12 ตัวอักษร</span></div>
      <div id="register-error" class="field-error" role="alert"></div><button class="button primary" type="submit">ส่งคำขอ</button></form><button id="back-login" class="button ghost" type="button">กลับไปเข้าสู่ระบบ</button></div></div>`;
  focusViewHeading();
  $('#back-login').addEventListener('click', () => loginPage());
  $('#register-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button:not([type=button])');
    button.disabled = true; button.textContent = 'กำลังส่งคำขอ…';
    try { await post(`${base()}/auth/register`, { role: state.role, name: control(form, 'name').value.trim(), username: control(form, 'username').value.trim(), email: control(form, 'email').value.trim(), contact: control(form, 'contact').value.trim(), password: control(form, 'password').value });
      $('#staff-root').innerHTML = `<div class="login-wrap"><div class="panel"><h1>ส่งคำขอแล้ว</h1><p class="lead">รอเจ้าหน้าที่อนุมัติบัญชี แล้วกลับมาเข้าสู่ระบบ</p><button id="back-login" class="button primary" type="button">กลับไปเข้าสู่ระบบ</button></div></div>`; $('#back-login').addEventListener('click', () => loginPage());
    } catch (error) { $('#register-error').textContent = error.message; button.disabled = false; button.textContent = 'ส่งคำขอ'; }
  });
}

function changePasswordPage(me) {
  $('#site-nav .mobile-staff-nav')?.remove();
  $('#staff-root').innerHTML = `<div class="login-wrap"><div class="panel"><h1>ตั้งรหัสผ่านใหม่</h1><p class="muted">บัญชี ${esc(me.username)} ใช้รหัสชั่วคราวอยู่ กรุณาตั้งรหัสของคุณก่อนเริ่มงาน</p>
    <form id="change-form"><div class="field"><label for="new-password">รหัสผ่านใหม่</label><input class="input" id="new-password" name="password" type="password" minlength="12" maxlength="200" required autocomplete="new-password"></div>
      <div class="field"><label for="confirm-password">ยืนยันรหัสผ่าน</label><input class="input" id="confirm-password" name="confirm" type="password" minlength="12" required autocomplete="new-password"></div>
      <div id="change-error" class="field-error" role="alert"></div><button class="button primary" type="submit">บันทึกรหัสใหม่</button></form></div></div>`;
  focusViewHeading();
  $('#change-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget;
    if (control(form, 'password').value !== control(form, 'confirm').value) return $('#change-error').textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
    const button = form.querySelector('button:not([type=button])'); button.disabled = true; button.textContent = 'กำลังบันทึก…';
    try { await post(`${base()}/auth/change-password`, { password: control(form, 'password').value }); toast('ตั้งรหัสผ่านใหม่แล้ว'); const me=await api(`${base()}/auth/me`); if(me.mfaSetupRequired)mfaEnrollmentPage();else await loadWorkspace(); }
    catch (error) { $('#change-error').textContent = error.message; button.disabled = false; button.textContent = 'บันทึกรหัสใหม่'; }
  });
}

async function loadWorkspace() {
  stopChat();
  workspaceProfile?.destroy();
  $('#staff-root').innerHTML = skeleton('list', 'กำลังโหลดงาน');
  try { state.data = await api(`${base()}/workspace`); if(!stopPresence)stopPresence=mountPresence(); restoreFilters(); renderWorkspace(); }
  catch (error) { if (error.code === 'PASSWORD_CHANGE_REQUIRED') return changePasswordPage(await api(`${base()}/auth/me`)); showError($('#staff-root'), error); }
}

let filterOwner = '';
function restoreFilters() { const key = `lightfix:filters:${state.role}:${state.data.user.id}`; if (filterOwner === key) return; filterOwner = key; try { Object.assign(state, readFilters(localStorage, key)); } catch { Object.assign(state, {reportStatus:'open',reportQuery:'',poleQuery:'',userQuery:''}); } }
function saveFilters() { try { localStorage.setItem(filterOwner, JSON.stringify({reportStatus:state.reportStatus,reportQuery:state.reportQuery,poleQuery:state.poleQuery,userQuery:state.userQuery})); } catch {} }
const workRevision = pole => state.data.poles.find(item => item.pole === pole)?.work_revision;
const workPayload = (pole, data) => ({...data, workRevision:workRevision(pole)});
function renderWorkspace() {
  stopChat();
  workspaceProfile?.destroy();
  const data = state.data, admin = state.role === 'admin';
  const primary = admin ? [['overview','งานรอ'],['reports','คิวงาน'],['jobs','กำลังซ่อม'],['messages','ข้อความ']] : [['mywork','งานของฉัน'],['reports','รับงาน'],['messages','ข้อความ']];
  const secondary = admin ? [['poles','ข้อมูลเสา'],['users','บัญชีผู้ใช้'],['history','ประวัติซ่อม'],['line','แจ้งเตือน LINE']] : [['poles','ข้อมูลเสา'],['history','ประวัติซ่อม']];
  const tabIcons={overview:'work',reports:'list',jobs:'wrench',mywork:'work',messages:'chat',poles:'location',users:'users',history:'history',line:'bell'};
  const buttons = tabs => tabs.map(([key,label]) => `<button type="button" data-tab="${key}" ${state.tab === key ? 'aria-current="page"' : ''}>${uiIcon(tabIcons[key],20)}<span>${label}</span></button>`).join('');
  $('#staff-root').innerHTML = `<div class="staff-layout"><aside class="staff-rail" id="staff-rail"><div class="staff-identity"><button class="staff-profile-button" type="button" aria-label="แก้ไขรูปโปรไฟล์ของฉัน">${avatarMarkup({name:data.user.name})}</button><h2>${roleLabel(state.role)}<span>${esc(data.user.name)}</span></h2></div><nav class="staff-rail-links" aria-label="เมนูพื้นที่ทำงาน"><div class="staff-nav-group"><h3>งานหลัก</h3>${buttons(primary)}</div><div class="staff-nav-group"><h3>ข้อมูลเพิ่มเติม</h3>${buttons(secondary)}</div></nav>${data.user.mfaEnabled?'':`<button class="button ghost small" type="button" data-mfa-setup>ตั้งค่า Authenticator</button>`}<button id="logout" class="button ghost small" type="button">ออกจากระบบ</button></aside><div class="staff-main"><div id="staff-content"></div></div></div><dialog class="dialog" id="task-dialog" aria-labelledby="dialog-title"></dialog>`;
  $('#site-nav .mobile-staff-nav')?.remove();
  $('#site-nav').insertAdjacentHTML('beforeend', `<div class="mobile-staff-nav" role="group" aria-label="เมนูพื้นที่${roleLabel(state.role)}"><p>พื้นที่${roleLabel(state.role)}</p><button type="button" data-mobile-profile>โปรไฟล์ของฉัน</button>${buttons(primary)}${buttons(secondary)}${data.user.mfaEnabled?'':`<button type="button" data-mfa-setup>ตั้งค่า Authenticator</button>`}<button type="button" data-mobile-logout>ออกจากระบบ</button></div>`);
  document.querySelectorAll('[data-mfa-setup]').forEach(button=>button.addEventListener('click',()=>{if(button.closest('.mobile-staff-nav')&&$('#site-nav.open'))$('.menu-toggle').click();mfaSetupDialog();}));
  const profileButton=$('.staff-profile-button'),owner=data.user.id;
  const updateProfile=profile=>{if(state.data?.user.id===owner&&profileButton.isConnected)profileButton.innerHTML=avatarMarkup(profile);};
  workspaceProfile=profileEditor($('#staff-root'),updateProfile,admin ? {getSettings:()=>state.data.displaySettings,onSettingsSaved:settings=>{state.data.displaySettings=settings;renderTab();}} : null);
  const editProfile=()=>workspaceProfile.open().catch(e=>toast(e.message));
  profileButton.onclick=editProfile;
  $('[data-mobile-profile]').onclick=()=>{if($('#site-nav.open'))$('.menu-toggle').click();editProfile();};
  api('/api/chat/profile').then(updateProfile).catch(()=>{});
  document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => {
    if (button.closest('.mobile-staff-nav')) $('.menu-toggle').click();
    navigateTab(button.dataset.tab);
  }));
  const logout = async () => {
    await post(`${base()}/auth/logout`);
    clearAccountDrafts(); loginPage();
  };
  $('#logout').addEventListener('click', logout);
  $('[data-mobile-logout]').addEventListener('click', logout);
  renderTab();
  if(!settingsPoll) settingsPoll=setInterval(async()=>{if(document.hidden||document.querySelector('dialog[open]')||!state.data)return;try{const settings=await api('/api/display-settings');if(JSON.stringify(settings)!==JSON.stringify(state.data.displaySettings)){state.data.displaySettings=settings;if(['overview','reports','jobs','mywork'].includes(state.tab))renderTab();}}catch{}},10000);
  focusViewHeading();
}
function navigateTab(tab) {
  if(tab==='messages'&&state.tab!=='messages')previousChatTab=state.tab;
  if (tab === 'reports' && state.role === 'technician') {
    state.reportStatus = '0';
    state.reportQuery = '';
    saveFilters();
  }
  const leavingChat = state.tab === 'messages' && tab !== 'messages';
  if (leavingChat) { state.tab = tab; return loadWorkspace(); }
  state.tab = tab; renderWorkspace();
  settle($('#staff-content h1'));
}

function renderTab() {
  const views = { mywork, overview, reports, jobs, poles, users, messages, history, line:lineSettings };
  views[state.tab]?.();
}
function enhanceTables(root = $('#staff-content')) {
  root.querySelectorAll('.data-table').forEach(table => {
    const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    table.querySelectorAll('tbody tr').forEach(row => [...row.children].forEach((cell, index) => {
      if (cell.tagName === 'TD') cell.dataset.label = headers[index] || '';
    }));
  });
}
function content(html) {
  $('#staff-content').dataset.view = state.tab;
  $('#staff-content').innerHTML = html; enhanceTables(); bindWorkActions();
  $('#staff-content [data-queue]')?.addEventListener('click', () => { state.reportStatus = 'open'; state.reportQuery = ''; saveFilters(); navigateTab('reports'); });
}
function dialog(html) {
  const target = $('#task-dialog'); target.innerHTML = html; target.showModal();
  const close = event => {
    if (target.querySelector('form[data-preparing="true"]')) { event?.preventDefault(); toast('กำลังเตรียมรูป รอสักครู่ก่อนกลับ'); return; }
    if (target.querySelector('form[data-saving="true"],form:not([data-unavailable="true"]) button[type="submit"]:disabled,#confirm-start:disabled,#confirm-reset:disabled')) { event?.preventDefault(); toast('กำลังบันทึก รอสักครู่ก่อนกลับ'); return; }
    if (event?.type !== 'cancel') target.close();
  };
  target.querySelector('[data-close]')?.addEventListener('click', close);
  target.oncancel = close;
  return target;
}
async function action(path, data, success, onSaved) {
  const pole = data.pole || state.data.jobs.find(job => path.includes(job.id))?.pole;
  await post(path, pole ? workPayload(pole, data) : data);
  onSaved?.(); toast(success);
  $('#task-dialog')?.close();
  // A failed refresh does not turn an already committed write into a failed save.
  try {
    state.data = await api(`${base()}/workspace`); renderWorkspace();
  } catch { showError($('#staff-root'), new Error(`${success} แต่โหลดรายการใหม่ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่`)); }
}
function formError(form, error) {
  const box = form?.querySelector('[data-error]'); if (!box) { toast(error.message); return; }
  box.textContent = error.message;
  if (error.code === 'LOGIN_REQUIRED') {
    const link=document.createElement('a'); link.className='button outline small'; link.href=`/${state.role}`; link.textContent='เข้าสู่ระบบอีกครั้ง';
    box.append(document.createElement('br'),link); return;
  }
  if (error.code !== 'WORK_CHANGED' && error.code !== 'STATUS_CHANGED') return;
  const button = document.createElement('button'); button.type = 'button'; button.className = 'button outline small'; button.textContent = 'โหลดข้อมูลงานล่าสุด';
  button.addEventListener('click', async () => {
    button.disabled = true; button.textContent = 'กำลังโหลดข้อมูล…';
    try {
      const latest = await api(`${base()}/workspace`); state.data = latest;
      const pole = form.dataset.pole, job = latest.jobs.find(item => item.id === form.dataset.jobId);
      const group = groupReports(latest.reports.filter(item => item.pole === pole && item.status < 2), latest.jobs, latest.users || [], latest.poles)[0];
      const unavailable = form.dataset.jobId ? !job || job.status !== 1 || (state.role !== 'admin' && (job.assigned_user_id || job.technician_id) !== latest.user.id) : !group?.open.length;
      const submit = form.querySelector('button:not([type="button"])');
      if (unavailable) {
        form.dataset.unavailable = 'true'; if (submit) submit.disabled = true;
        box.innerHTML = '<p>งานนี้ปิดแล้วหรือเปลี่ยนผู้รับผิดชอบ ร่างของคุณยังเก็บไว้ กลับไปตรวจรายการงานล่าสุด</p><button type="button" class="button outline small" data-return-work>กลับไปรายการงาน</button>';
        box.querySelector('button').addEventListener('click', () => renderWorkspace()); return;
      }
      const note = job?.public_note || '', instructions = job?.instructions || group?.open[0]?.instructions || '';
      const assignedId=job?.assigned_user_id || job?.technician_id || group?.assignedId;
      const assignedName=latest.users?.find(user=>user.id===assignedId)?.display_name || (assignedId===latest.user.id?latest.user.name:assignedId?'มอบหมายแล้ว':'ยังไม่มอบหมาย');
      const dueAt=job?.due_at || group?.dueAt;
      box.innerHTML = `<p>โหลดข้อมูลล่าสุดแล้ว ข้อความและรูปที่คุณกำลังเตรียมยังอยู่</p><div class="latest-work"><strong>ข้อมูลล่าสุดของเสา ${esc(pole)}</strong><p>สถานะ: ${job ? 'กำลังซ่อม' : 'รอรับงาน'}</p><p>ผู้รับผิดชอบ: ${esc(assignedName)}</p><p>กำหนดเสร็จ: ${date(dueAt)}</p><p>รายละเอียดงาน: ${esc(instructions || 'ไม่มี')}</p><p>บันทึกล่าสุด: ${esc(note || 'ยังไม่มี')}</p></div><label class="inline"><input type="checkbox" required> ตรวจสอบข้อมูลล่าสุดแล้ว และต้องการบันทึกข้อมูลที่กรอก</label>`;
      box.querySelector('input').focus();
    } catch (failure) { box.firstChild.textContent = `${failure.message} `; button.disabled = false; button.textContent = 'ลองโหลดข้อมูลอีกครั้ง'; }
  });
  box.append(document.createElement('br'), button);
}

const draftMemory = new Map(), draftPhotos = new Map();
const draftKey = (type, jobId) => `lightfix:work-draft:${state.role}:${state.data.user.id}:${type}:${jobId}`;
function readDraft(key) {
  const memory=readWorkDraft({getItem:()=>JSON.stringify(draftMemory.get(key)||null)},key);
  if(memory)return memory;
  draftMemory.delete(key); draftPhotos.delete(key);
  try { return readWorkDraft(sessionStorage,key); } catch { return null; }
}
function deleteDraft(key) { draftMemory.delete(key); draftPhotos.delete(key); try { sessionStorage.removeItem(key); } catch {} }
function clearAccountDrafts() {
  const prefix = `lightfix:work-draft:${state.role}:${state.data.user.id}:`;
  for (const key of draftMemory.keys()) if (key.startsWith(prefix)) deleteDraft(key);
  try { Object.keys(sessionStorage).filter(key=>key.startsWith(prefix)).forEach(key=>sessionStorage.removeItem(key)); } catch {}
}
function attachDraft(form, type, job) {
  const key = draftKey(type,job.draftId || job.id), draft = readDraft(key);
  form.dataset.jobId = job.id; form.dataset.pole = job.pole;
  const fields = [...form.elements].filter(el=>['note','cause','causeDetail'].includes(el.name));
  if (draft) for (const field of fields) if (typeof draft.fields[field.name] === 'string') field.value = draft.fields[field.name];
  const status = document.createElement('p'); status.className = 'field-note draft-status'; status.setAttribute('role','status'); form.prepend(status);
  const save = () => {
    const values = Object.fromEntries(fields.map(field=>[field.name,field.value]));
    const hasPhoto = draftPhotos.has(key), value = { fields:values, hasPhoto, updatedAt:Date.now() };
    draftMemory.set(key,value); let saved = false;
    try { saved = saveWorkDraft(sessionStorage,key,values,hasPhoto); } catch {}
    status.textContent = saved ? `เก็บข้อความร่างในแท็บนี้ 24 ชั่วโมง ยังไม่ได้ส่งข้อมูล${hasPhoto ? ' รูปต้องเลือกใหม่หากโหลดหน้าใหม่' : ''}` : 'เก็บร่างได้ระหว่างเปิดหน้านี้เท่านั้น อย่าปิดแท็บก่อนบันทึก';
  };
  status.textContent = draft ? `เรียกคืนร่างแล้ว${draft.hasPhoto && !draftPhotos.has(key) ? ' กรุณาเลือกรูปอีกครั้งหลังโหลดหน้าใหม่' : ''}` : 'เก็บข้อความร่างในแท็บนี้ รูปเก็บได้จนกว่าจะโหลดหน้าใหม่หรือปิดแท็บ';
  form.addEventListener('input', save); form.addEventListener('change', save);
  const clear = document.createElement('details'); clear.className = 'draft-manage'; clear.innerHTML = '<summary>จัดการร่างในเครื่อง</summary><p class="field-note">ล้างเฉพาะข้อความและรูปที่เตรียมในฟอร์มนี้ ไม่เปลี่ยนข้อมูลงานที่บันทึกแล้ว</p><button type="button" class="button outline small">ล้างร่างและเริ่มใหม่</button>';
  clear.querySelector('button').addEventListener('click',()=>{ deleteDraft(key); form.reset(); form.querySelector('[data-error]').textContent=''; if (form.dataset.unavailable !== 'true') { const submit=form.querySelector('button:not([type="button"])'); submit.disabled=false; } resetPhoto(); status.textContent='ล้างร่างแล้ว ข้อมูลงานที่บันทึกไว้ยังอยู่'; });
  form.insertBefore(clear,form.querySelector('.dialog-actions'));
  const input = control(form,'photo'), preview = form.querySelector('[data-photo-preview]'), preparation = form.querySelector('[data-photo-status]');
  let generation = 0;
  const resetPhoto = () => { generation++; delete form.dataset.preparing; if (!input) return; input.value=''; input.required=true; preview.hidden=true; preview.querySelector('img')?.remove(); if (preparation) preparation.textContent=''; };
  const displayPhoto = () => { if (!input) return; const photo=draftPhotos.get(key); input.required=!photo; preview.hidden=!photo; preview.querySelector('img')?.remove(); if(photo) { const image=document.createElement('img'); image.alt='ตัวอย่างรูปหลังซ่อมที่เตรียมส่ง'; image.src=photo.data; preview.prepend(image); preview.querySelector('figcaption').textContent=`${photo.name} · หลังย่อ ${repairPhotoSize(photo.data)}`; } };
  displayPhoto();
  input?.addEventListener('change',async()=>{
    const file=input.files[0], version=++generation, submit=form.querySelector('button:not([type="button"])');
    draftPhotos.delete(key); displayPhoto(); if(!file) {save();return;}
    form.dataset.preparing='true'; submit.disabled=true; preparation.textContent='กำลังเตรียมรูป…';
    try { const data=await photoData(file); if(version!==generation)return; draftPhotos.set(key,{data,name:file.name}); displayPhoto(); preparation.textContent='รูปพร้อมส่ง ตรวจภาพก่อนยืนยันปิดงาน'; save(); }
    catch(error) { if(version!==generation)return; input.value=''; preparation.textContent=error.message; save(); }
    finally { if(version===generation) { delete form.dataset.preparing; if(form.dataset.unavailable!=='true')submit.disabled=false; } }
  });
  form.querySelector('[data-remove-photo]')?.addEventListener('click',()=>{draftPhotos.delete(key);resetPhoto();save();});
  return { clear:()=>deleteDraft(key), photo:()=>draftPhotos.get(key)?.data || '' };
}

function overview() {
  const d=state.data, waiting=groupReports(d.reports.filter(r=>r.status===0),d.jobs,d.users||[],d.poles), active=groupReports(d.reports.filter(r=>r.status===1),d.jobs,d.users||[],d.poles), groups=[...waiting,...active];
  const viewer = { viewerId: d.user.id, viewerName: d.user.name };
  const cards=cardsForDisplay(groups);
  content(`<h1>งานรอจัดการ</h1><p class="muted">ดูงานรายเสาและติดตามสถานะการซ่อม</p><div class="metric-row"><div class="metric"><strong>${waiting.length}</strong><span>เสารอเริ่มงาน</span><span>${waiting.reduce((n,g)=>n+g.reports.length,0)} เรื่องแจ้ง</span></div><div class="metric"><strong>${active.length}</strong><span>เสากำลังซ่อม</span><span>${active.reduce((n,g)=>n+g.reports.length,0)} เรื่องแจ้ง</span></div><div class="metric"><strong>${d.notifications.filter(n=>!n.read_at).length+(d.chat_unread||0)}</strong><span>ข้อความยังไม่อ่าน</span></div></div><section class="staff-section"><div class="section-head"><h2>เรื่องที่ต้องดำเนินการ</h2><button class="button outline small" data-queue>เปิดคิวทั้งหมด</button></div>${cards.length ? `<div class="overview-grid">${cards.slice(0,8).map(group=>overviewCard(group,{...viewer,active:group.reports[0].status===1,showCancel:!!d.displaySettings?.showCancel})).join('')}</div>` : '<div class="empty">ยังไม่มีเสาที่ต้องดำเนินการ</div>'}</section>`);
}
function jobGroup(job) {
  const d=state.data, rows=d.reports.filter(report => report.jobId === job.id && report.status === 1);
  return groupReports(rows,[job],d.users||[],d.poles)[0] || {pole:job.pole,reports:[],open:[],urgent:false,job,assignedId:job.assigned_user_id||job.technician_id,assignedName:'',location:d.poles.find(p=>p.pole===job.pole)?.location||'',dueAt:job.due_at,firstAt:job.started_at};
}
function bindWorkActions() {
  const root=$('#staff-content');
  root.querySelectorAll('[data-start-pole]').forEach(button => {
    button.addEventListener('click', () => receiveReports(button));
  });
  root.querySelectorAll('[data-note]').forEach(button=>button.addEventListener('click',()=>noteJob(button.dataset.note)));
  root.querySelectorAll('[data-finish]').forEach(button=>button.addEventListener('click',()=>finishJob(button.dataset.finish,button.dataset.finishReport)));
  root.querySelectorAll('[data-cancel-pole]').forEach(button => {
    button.addEventListener('click', () => cancelPole(button.dataset.cancelPole, button.dataset.cancelReport));
  });
  root.querySelectorAll('[data-open-pole]').forEach(button=>button.addEventListener('click',()=>{state.reportStatus='open';state.reportQuery=button.dataset.openPole;saveFilters();navigateTab('reports');}));
  root.querySelectorAll('[data-photo-privacy]').forEach(button=>button.addEventListener('click',()=>photoPrivacyDialog(button.dataset.photoPrivacy)));
}
function photoPrivacyDialog(reportId) {
  const report=state.data.reports.find(item=>item.id===reportId);
  if(!report?.photoPrivacy)return;
  const settings=report.photoPrivacy;
  const target=dialog(`<h2 id="dialog-title">การแสดงรูปสาธารณะ</h2><p>เรื่อง ${esc(report.symptom)} · เสา ${esc(report.pole)}</p><p class="muted">ซ่อนรูปจากหน้าสาธารณะโดยเก็บไฟล์ต้นฉบับไว้ สำเนาที่เคยดาวน์โหลดไปแล้วจะยังอยู่</p><form id="photo-privacy-form"><label class="inline"><input type="checkbox" name="hideBefore" ${settings.hideBefore?'checked':''} ${!settings.hasBefore?'disabled':''}> ซ่อนรูปก่อนซ่อม ${!settings.hasBefore?'(ไม่มีรูป)':''}</label><label class="inline"><input type="checkbox" name="hideAfter" ${settings.hideAfter?'checked':''} ${!settings.hasAfter?'disabled':''}> ซ่อนรูปหลังซ่อม ${!settings.hasAfter?'(ไม่มีรูป)':''}</label><div class="field"><label for="photo-privacy-reason">เหตุผล</label><textarea id="photo-privacy-reason" name="reason" maxlength="500" required></textarea></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button type="submit" class="button primary">บันทึก</button></div></form>`);
  target.querySelector('form').addEventListener('submit',event=>submitStaffForm(event,form=>action(`/api/admin/reports/${report.id}/photo-privacy`,{hideBefore:control(form,'hideBefore').checked,hideAfter:control(form,'hideAfter').checked,reason:control(form,'reason').value},'บันทึกการแสดงรูปแล้ว'),formError));
}
function reportResults(rows,d) {
  const status=state.reportStatus||'open', groups=cardsForDisplay(groupQueueReports(rows,d.jobs,d.users||[],d.poles,status)).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||a.firstAt-b.firstAt);
  const pending=rows.filter(report=>report.status===0).length, active=rows.filter(report=>report.status===1).length;
  return groups.length?`<p class="queue-counts muted" role="status">${new Set(groups.map(group=>group.pole)).size} เสา · ${rows.length} เรื่องแจ้ง${status==='open'?` · รอรับ ${pending} เรื่อง · กำลังซ่อม ${active} เรื่อง`:''}</p><div class="work-grid queue-grid">${groups.map(queuePoleCard).join('')}</div>`:`<div class="empty"><p>ไม่พบเรื่องแจ้ง${state.reportQuery?`สำหรับ “${esc(state.reportQuery)}”`:''} ในตัวกรอง ${esc(({open:'เรื่องที่ต้องดำเนินการ','0':'รอรับเรื่อง','1':'กำลังซ่อม','2':'ซ่อมเสร็จ','3':'ยกเลิก',all:'ทุกสถานะ'})[state.reportStatus||'open'])}</p><button type="button" class="button outline small" data-clear-report-filters>ล้างตัวกรอง</button></div>`;
}
function queuePoleCard(group) {
  const { jobs, users, user, poles }=state.data;
  const admin=state.role==='admin', pole=esc(group.pole), count=group.reports.length;
  const job=group.job, status=job?1:group.reports[0]?.status??0;
  const [statusText,statusClass]=[
    ['รอรับเรื่อง','is-waiting'], ['กำลังซ่อม','is-working'],
    ['ซ่อมเสร็จ','is-complete'], ['ยกเลิก','is-cancelled']
  ][status]||['ไม่ทราบสถานะ',''];
  const pending=group.reports.filter(report=>report.status===0);
  const activeJob=jobs.find(item=>item.pole===group.pole&&item.status===1);
  const ownerId=activeJob?.assigned_user_id||activeJob?.technician_id;
  const canReceive=!admin&&pending.length>0&&pending.length===count&&(!activeJob||ownerId===user.id);
  const dangerous=[...new Set(group.open.map(report=>report.symptom))].filter(symptom=>/สายไฟ|เสาหรือโคมชำรุด/.test(symptom));
  const owner=group.assignedName||(group.assignedId===user.id?user.name:group.assignedId?'มอบหมายแล้ว':'ยังไม่มอบหมาย');
  const overdue=group.dueAt<Date.now();
  const instructions=job?.instructions||group.open[0]?.instructions;

  const reportControl=report=>{
    if(canReceive&&report.status===0) {
      return `<button type="button" class="button outline queue-receive" data-start-pole="${pole}" data-start-report="${esc(report.id)}" aria-label="รับเรื่อง ${esc(report.symptom)} ของเสา ${pole}">รับงานนี้</button>`;
    }
    if(!admin&&report.status===1&&job&&report.jobId===job.id&&(job.assigned_user_id||job.technician_id)===user.id) {
      return `<button type="button" class="button outline queue-receive" data-finish="${esc(job.id)}" data-finish-report="${esc(report.id)}" aria-label="ซ่อมเสร็จเรื่อง ${esc(report.symptom)}">ซ่อมเสร็จเรื่องนี้</button>`;
    }
    if(admin&&report.status<2) return cancelWorkButton(group.pole,report,!!state.data.displaySettings?.showCancel);
    return '';
  };
  const summaryRows=group.reports.map(report=>{
    const completed=report.status===2;
    const reportJob=completed?jobs.find(item=>item.id===report.jobId):null;
    const reporterOwner=reportJob?.technician_name||users?.find(item=>item.id===(reportJob?.assigned_user_id||reportJob?.technician_id))?.display_name||'ไม่ระบุช่าง';
    const assignedTo=completed?reporterOwner:owner;
    const reportStatusLabel=['รอรับเรื่อง','กำลังซ่อม','ซ่อมเสร็จ','ยกเลิก'][report.status]||'ไม่ทราบสถานะ';
    const reportStatus=`<span class="report-status-dot ${['wait','doing','done','cancel'][report.status]||'wait'}" title="${reportStatusLabel}" aria-hidden="true"></span><span class="visually-hidden">สถานะ: ${reportStatusLabel}</span>`;
    return `<li class="queue-summary-row">
      <div class="queue-summary-copy"><div class="queue-summary-title"><strong>${esc(report.symptom||'ไม่ระบุอาการ')}</strong>${reportStatus}</div><span class="muted">แจ้งเมื่อ ${date(report.at)}</span><span class="muted">ผู้รับผิดชอบ: ${esc(assignedTo)}</span><p class="record-photo-links"><span>${reporterContact(report)}</span> · ${admin&&report.photoPrivacy?.hideBefore ? '<span class="muted">ซ่อนรูปก่อนซ่อมจากสาธารณะ</span>' : repairPhoto('before',report.hasBefore?report.id:null)}${admin&&report.photoPrivacy?.hideAfter ? ' · <span class="muted">ซ่อนรูปหลังซ่อมจากสาธารณะ</span>' : report.hasAfter?` · ${repairPhoto('after',report.id)}`:''}</p></div>
      ${admin && state.data.displaySettings?.showPhotoControls && report.photoPrivacy && (report.photoPrivacy.hasBefore||report.photoPrivacy.hasAfter) ? `<button type="button" class="button outline small" data-photo-privacy="${esc(report.id)}">จัดการการแสดงรูป</button>` : ''}${reportControl(report)}
    </li>`;
  }).join('');

  const actions=[];
  if(admin&&(group.open.length||job)) { const cancelButton=cancelWorkButton(group.pole,null,!!state.data.displaySettings?.showCancel); if(cancelButton) actions.push(cancelButton); }
  if(!admin&&job) {
    if(count>1) actions.push(`<button class="button primary" data-finish="${esc(job.id)}">ซ่อมเสร็จทั้ง ${count} เรื่อง</button>`);
    actions.push(`<button class="button outline" data-note="${esc(job.id)}">บันทึกความคืบหน้า</button>`);
  }

  return `<article class="panel staff-record-card" data-work-pole="${pole}">
    <header class="staff-record-head">
      <div><h2 class="number">${pole}</h2><p class="muted">${esc(group.location||'ยังไม่ระบุตำแหน่ง')}</p>${mapLocationMarkup(group.pole,poles,group.location,group)}</div>
      <span class="queue-status ${statusClass}">${statusText} · ${count} เรื่องแจ้ง</span>
    </header>
    ${group.urgent&&group.open.length?`<div class="queue-inline-danger">${uiIcon('warning',22)}<strong>เสี่ยงอันตราย: ${esc(dangerous.join(' · ')||'ตรวจสอบอาการแจ้ง')}</strong></div>`:''}
    ${group.dueAt?`<p class="small ${overdue?'overdue':'muted'}">${overdue?'เกินกำหนด':'กำหนดเสร็จ'} ${date(group.dueAt)}</p>`:''}
    ${instructions?`<p class="queue-inline-instruction">รายละเอียดงาน: ${esc(instructions)}</p>`:''}
    ${job?.public_note?`<p class="queue-inline-instruction"><strong>บันทึกล่าสุด:</strong> ${esc(job.public_note)}</p>`:''}
    <ul class="queue-summary-list" aria-label="เรื่องแจ้งของเสา ${pole}">${summaryRows}</ul>
    ${actions.length?`<div class="queue-inline-actions">${actions.join('')}</div>`:''}
    ${canReceive&&count>1?`<div class="queue-inline-actions"><button type="button" class="button primary" data-start-pole="${pole}">รับทั้ง ${count} เรื่อง</button></div>`:''}
  </article>`;
}
function repairPhoto(kind, reportId) {
  const phase=kind==='before'?'ก่อนซ่อม':'หลังซ่อม';
  const icon=uiIcon('image',18);
  return reportId
    ? `<a href="/media/${encodeURIComponent(reportId)}/${kind}">${icon} ดูรูป${phase}</a>`
    : `<span class="muted">${icon} ไม่มีรูป${phase}</span>`;
}
function activeCards(jobs) {
  const groups=cardsForDisplay(jobs.map(jobGroup)).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||(a.dueAt||Infinity)-(b.dueAt||Infinity)||a.firstAt-b.firstAt);
  return groups.length?`<div class="work-grid">${groups.map(queuePoleCard).join('')}</div>`:'<div class="empty"><p>ยังไม่มีงานที่กำลังซ่อม</p><p class="small muted">รับงานจากรายการรอรับเพื่อเริ่มบันทึกการซ่อม</p></div>';
}
function mywork() {
  const d=state.data, waiting=d.reports.filter(report=>report.status===0), active=d.jobs.filter(job=>job.status===1 && (job.assigned_user_id||job.technician_id)===d.user.id), groups=cardsForDisplay(groupReports(waiting,d.jobs,d.users||[],d.poles));
  const view=state.workView||'active';
  content(`<div class="section-head"><h1>งานของฉัน</h1><button class="button outline small" id="refresh-mywork">โหลดงานล่าสุด</button></div><p class="muted">เปิดงานเพื่อดูอาการ รูป และบันทึกผลการซ่อม</p><div class="work-switch" role="group" aria-label="ประเภทงานของฉัน"><button type="button" data-work-view="active" aria-pressed="${view==='active'}">กำลังทำ <span class="number">${cardsForDisplay(active.map(jobGroup)).length}</span></button><button type="button" data-work-view="waiting" aria-pressed="${view==='waiting'}">รับงาน <span class="number">${groups.length}</span></button></div><section aria-label="${view==='active'?'งานกำลังซ่อม':'งานที่รับได้'}">${view==='active'?activeCards(active):groups.length?`<div class="work-grid">${groups.map(queuePoleCard).join('')}</div>`:'<div class="empty"><p>ยังไม่มีเรื่องแจ้งที่รับได้</p><button class="button outline" data-open-available>ไปหน้ารับงาน</button></div>'}</section>`);
  $('#refresh-mywork').addEventListener('click',loadWorkspace);
  document.querySelectorAll('[data-work-view]').forEach(button=>button.addEventListener('click',()=>{if((state.workView||'active')===button.dataset.workView)return;state.workView=button.dataset.workView;mywork();document.querySelector(`[data-work-view="${state.workView}"]`).focus();reveal($('#staff-content section[aria-label]'));}));
  $('[data-open-available]')?.addEventListener('click',()=>{state.reportStatus='0';state.reportQuery='';saveFilters();navigateTab('reports');});
}
function reports() {
  const d=state.data, status=state.reportStatus||'open', query=state.reportQuery||'';
  content(`<h1>${state.role==='admin'?'คิวงานรายเสา':'รับงาน'}</h1><p class="muted">${state.role==='admin'?'ดูอาการ รูป และติดตามสถานะงาน งานที่เสี่ยงอันตรายอยู่บนสุด':'ดูอาการและรูปก่อนรับงาน งานที่เสี่ยงอันตรายอยู่บนสุด'}</p><div class="toolbar queue-toolbar"><div class="queue-filter-field"><label for="report-status">แสดงงาน</label><select id="report-status">${[['open','เรื่องที่ต้องดำเนินการ'],['0','รอรับเรื่อง'],['1','กำลังซ่อม'],['2','ซ่อมเสร็จ'],['3','ยกเลิก'],['all','ทุกสถานะ']].map(([key,label])=>`<option value="${key}" ${status===key?'selected':''}>${label}</option>`).join('')}</select></div><div class="queue-filter-field"><label for="report-search">ค้นหา</label><input class="input" id="report-search" type="search" placeholder="หมายเลขเสาหรืออาการ" value="${esc(query)}"></div></div><div id="report-results">${reportResults(queueReports(d,status,query),d)}</div>`);
  const draw=()=>{$('#report-results').innerHTML=reportResults(queueReports(d,state.reportStatus||'open',state.reportQuery||''),d);bindWorkActions();};
  $('#report-results').addEventListener('click',event=>{if(!event.target.closest('[data-clear-report-filters]'))return;state.reportStatus='open';state.reportQuery='';saveFilters();$('#report-status').value='open';syncMobilePicker($('#report-status'));$('#report-search').value='';draw();$('#report-search').focus();});
  $('#report-status').addEventListener('change',event=>{state.reportStatus=event.target.value;saveFilters();draw();reveal($('#report-results .queue-counts'));});
  $('#report-search').addEventListener('input',event=>{state.reportQuery=event.target.value;saveFilters();draw();});
}

async function receiveReports(button) {
  const { startPole: pole, startReport } = button.dataset;
  const pending = state.data.reports.filter(report => report.pole === pole && report.status === 0);
  const reportIds = startReport ? pending.filter(report => report.id === startReport).map(report => report.id)
    : pending.map(report => report.id);
  if (!reportIds.length || reportIds.length > 3) {
    toast('รายการเปลี่ยนไปแล้ว กรุณาโหลดงานล่าสุด');
    return;
  }
  const controls = button.closest('[data-work-pole]').querySelectorAll('[data-start-pole]');
  controls.forEach(control => { control.disabled = true; });
  try {
    await action('/api/jobs/start', { pole, reportIds }, 'รับงานแล้ว');
  } catch (error) {
    toast(error.message);
    await loadWorkspace();
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
}
function cancelPole(pole, reportId) {
  const report = reportId && state.data.reports.find(item => item.id === reportId && item.pole === pole && item.status < 2);
  if (reportId && !report) return toast('ไม่พบเรื่องที่ยกเลิกได้ กรุณาโหลดงานล่าสุด');
  const title = report ? 'ยกเลิกเรื่องนี้' : 'ยกเลิกทุกเรื่องที่ยังเปิด';
  const affected = report
    ? `<p><strong>${esc(report.symptom)}</strong><br>แจ้งเมื่อ ${date(report.at)}</p><p>การยกเลิกมีผลเฉพาะเรื่องที่เลือก</p>`
    : '<p>เรื่องที่รอรับและกำลังซ่อมของเสานี้จะถูกยกเลิกทั้งหมด</p>';
  const target = dialog(`<h2 id="dialog-title">${title} · เสา ${esc(pole)}</h2>
    ${affected}
    <p>เหตุผลจะแสดงในหน้าติดตามเรื่อง</p>
    <form><div class="field"><label for="cancel-note">เหตุผลที่ยกเลิก</label>
    <textarea class="input" id="cancel-note" name="note" required maxlength="500" rows="3"></textarea></div>
    <div class="field-error" data-error role="alert"></div>
    <div class="dialog-actions">
      <button type="button" class="button outline" data-close>กลับ</button>
      <button type="submit" class="button danger">ยืนยันยกเลิก</button>
    </div></form>`);
  const form = target.querySelector('form');
  form.dataset.pole = pole;
  form.addEventListener('submit', event => submitStaffForm(event, async currentForm => {
    const note = control(currentForm, 'note').value.trim();
    if (!note) throw new Error('กรุณากรอกเหตุผลที่ยกเลิก');
    await action('/api/admin/cancel', { pole, note, reportId }, report ? 'ยกเลิกเรื่องที่เลือกแล้ว' : 'ยกเลิกเรื่องของเสาแล้ว');
  }, formError));
}
function jobs() {
  content(`<h1>งานกำลังซ่อม</h1><p class="muted">ดูอาการ รูปก่อนซ่อม และความคืบหน้าของงาน</p>${activeCards(state.data.jobs.filter(job=>job.status===1))}`);
}
function noteJob(jobId) {
  const job=state.data.jobs.find(item=>item.id===jobId);
  const target=dialog(`<h2 id="dialog-title">บันทึกงานเสา ${esc(job.pole)}</h2><form id="note-form"><div class="field"><label for="job-note">ข้อความความคืบหน้า</label><textarea id="job-note" name="note" rows="4" maxlength="500">${esc(job.public_note)}</textarea><span class="field-note">ข้อความนี้แสดงบนหน้าติดตามเรื่อง</span></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับและเก็บร่าง</button><button class="button primary" type="submit">บันทึก</button></div></form>`);
  const form=target.querySelector('form'), draft=attachDraft(form,'note',job);
  form.addEventListener('submit',event=>submitStaffForm(event, f=>action(`${base()}/jobs/${jobId}/note`,{note:control(f,'note').value},'บันทึกความคืบหน้าแล้ว',draft.clear),formError));
}
function finishJob(jobId,reportId) {
  const job=state.data.jobs.find(item=>item.id===jobId);
  const report=reportId&&state.data.reports.find(item=>item.id===reportId&&item.jobId===jobId&&item.status===1);
  if(!job||(reportId&&!report))return toast('กรุณาโหลดงานล่าสุด');
  const target=dialog(`<h2 id="dialog-title">${report?`ซ่อมเสร็จเรื่องนี้ · ${esc(job.pole)}`:`ปิดงานเสา ${esc(job.pole)}`}</h2><p>${report?`อาการ: ${esc(report.symptom)} · `:''}ตรวจรูปหลังซ่อมและสาเหตุก่อนส่ง ข้อความและรูปอาจแสดงต่อสาธารณะ</p><form id="finish-form"><div class="field"><label for="finish-cause">สาเหตุ <span class="required">*</span></label><select id="finish-cause" name="cause" required><option value="">เลือกสาเหตุ</option>${state.data.causes.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div><div class="field"><label for="finish-detail">รายละเอียดสาเหตุ (ถ้ามี)</label><textarea id="finish-detail" name="causeDetail" rows="2"></textarea></div><div class="field"><label for="finish-note">บันทึกสำหรับผู้แจ้ง</label><textarea id="finish-note" name="note" rows="2" maxlength="500">${esc(job.public_note)}</textarea></div><div class="field"><label for="finish-photo">รูปหลังซ่อม <span class="required">*</span></label><input id="finish-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" required aria-describedby="finish-photo-help finish-photo-status"><span class="field-note" id="finish-photo-help">ถ่ายรูปหรือเลือกจากเครื่อง · JPG, PNG หรือ WebP ต้นฉบับไม่เกิน ${MAX_REPAIR_PHOTO_MB} MB ระบบย่อรูปก่อนส่ง</span><span class="field-note" id="finish-photo-status" data-photo-status role="status"></span><figure class="repair-photo-preview" data-photo-preview hidden><figcaption></figcaption><button class="button outline small" type="button" data-remove-photo>นำรูปนี้ออก</button></figure></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับและเก็บร่าง</button><button class="button primary" type="submit">ยืนยันปิดงาน</button></div></form>`);
  const form=target.querySelector('form'), draft=attachDraft(form,'finish',report?{...job,draftId:jobId+'-'+reportId}:job);
  form.addEventListener('submit',event=>submitStaffForm(event,async f=>{
    const photo=draft.photo()||await photoData(control(f,'photo').files[0]);
    if(!photo)throw new Error('เลือกรูปหลังซ่อมและตรวจภาพก่อนปิดงาน');
    await action(`${base()}/jobs/${jobId}/finish`,{cause:control(f,'cause').value,causeDetail:control(f,'causeDetail').value,note:control(f,'note').value,photo,...(reportId?{reportId}:{})},reportId?'ซ่อมเสร็จเรื่องที่เลือกแล้ว':'ปิดงานซ่อมแล้ว',draft.clear);
  },formError));
}

function poleRepairHistoryCard(job) {
  const completed=job.status===2;
  return `<article class="staff-record-card">
    <header class="staff-record-head">
      <div>
        <h4>${completed&&job.completed_at?`ซ่อมเสร็จ ${date(job.completed_at)}`:`เริ่มซ่อม ${date(job.started_at)}`}</h4>
        <p>ผู้รับผิดชอบ: ${esc(job.technician_name||'ไม่ระบุช่าง')}</p>
      </div>
      ${completed?'':badge(job.status)}
    </header>
    <details class="staff-card-details">
      <summary>ดูรูปและรายละเอียดการซ่อม</summary>
      <div class="staff-record-body">
        ${completed&&job.completed_at?`<p class="muted">เริ่มซ่อม ${date(job.started_at)}</p>`:''}
        <p><strong>สาเหตุ:</strong> ${esc(job.cause||'ยังไม่บันทึก')} ${esc(job.cause_detail)}</p>
        ${job.public_note?`<p class="pole-note">${esc(job.public_note)}</p>`:''}
        <p class="record-photo-links">${repairPhoto('before',job.before_report_id)} · ${repairPhoto('after',job.has_after?job.report_id:null)}</p>
      </div>
    </details>
  </article>`;
}

function poles() {
  const rows = state.data.poles;
  let listPage = 1, selected = '', detailTab = 'summary', requestVersion = 0, detailData, listScroll = 0;
  content(`<div class="pole-browser"><section class="pole-master" aria-labelledby="poles-title"><div class="section-head"><h1 id="poles-title">ข้อมูลเสา</h1>${state.role === 'admin' ? '<button type="button" class="button action-pill action-pill-add" id="new-pole"><span class="action-pill-plus" aria-hidden="true">+</span> เพิ่มเสา</button>' : ''}</div><p class="muted">เลือกเสาเพื่อดูสรุปและประวัติการซ่อม</p>
    <div class="pole-search"><label class="eyeless" for="pole-filter">ค้นหาเลขเสาหรือตำแหน่ง</label><input class="input" id="pole-filter" placeholder="ค้นหาเลขเสาหรือตำแหน่ง"></div>
    <p class="small muted" id="pole-count"></p><div class="pole-list" id="pole-rows" aria-label="รายการเสา"></div><div class="pole-pagination" id="pole-list-pages"></div></section>
    <section id="pole-reader" class="pole-reader" aria-label="รายละเอียดเสา" hidden><div class="empty">เลือกเสาจากรายการเพื่อดูข้อมูล</div></section></div>`);
  const root = $('#staff-content .pole-browser'), reader = root.querySelector('.pole-reader');
  const draw = () => {
    const filter = $('#pole-filter').value.trim().toLocaleLowerCase('th');
    const filtered = rows.filter(p => !filter || `${p.pole} ${p.location || ''}`.toLocaleLowerCase('th').includes(filter));
    listPage = Math.min(listPage, Math.max(1,Math.ceil(filtered.length/50)));
    $('#pole-count').textContent = `${filtered.length} เสา${filter ? ` จากทั้งหมด ${rows.length} เสา` : ''}`;
    reader.remove();
    $('#pole-rows').innerHTML = filtered.slice((listPage-1)*50,listPage*50).map(p => `<article class="panel staff-record-card pole-list-card"><button type="button" class="pole-row ${selected === p.pole ? 'selected' : ''}" data-pole-detail="${esc(p.pole)}" aria-label="ดูรายละเอียดเสา ${esc(p.pole)}" aria-expanded="${selected === p.pole}" ${selected === p.pole ? 'aria-controls="pole-reader"' : ''}><span class="pole-row-identity"><strong class="number">${esc(p.pole)}</strong><span>${esc(p.location || 'ไม่ระบุตำแหน่ง')}</span>${p.active ? '' : '<small>ปิดใช้งาน</small>'}</span><span class="pole-row-counts"><span class="pole-count-open">ค้าง <b>${p.open_count}</b> เรื่อง</span><span class="pole-count-done">ซ่อมแล้ว <b>${p.repair_count}</b> ครั้ง</span></span><span class="pole-chevron" aria-hidden="true">${uiIcon('arrowRight',22)}</span></button></article>`).join('') || '<p class="empty">ไม่พบเสาที่ค้นหา ลองเปลี่ยนคำค้น</p>';
    const selectedButton = Array.from(root.querySelectorAll('[data-pole-detail]')).find(button => button.dataset.poleDetail === selected);
    reader.hidden = !selectedButton;
    (selectedButton?.closest('.pole-list-card') || root).append(reader);
    $('#pole-list-pages').innerHTML = filtered.length > 50 ? `<button class="button outline small" data-list-page="${listPage-1}" ${listPage===1?'disabled':''}>ก่อนหน้า</button><span>หน้า ${listPage} / ${Math.ceil(filtered.length/50)}</span><button class="button outline small" data-list-page="${listPage+1}" ${listPage*50>=filtered.length?'disabled':''}>ถัดไป</button>` : '';
    root.querySelectorAll('[data-list-page]').forEach(b=>b.addEventListener('click',()=>{listPage=Number(b.dataset.listPage);draw();}));
    root.querySelectorAll('[data-pole-detail]').forEach(b=>b.addEventListener('click',()=>{if(selected===b.dataset.poleDetail)return close();listScroll=window.scrollY;selected=b.dataset.poleDetail;detailTab='summary';detailData=null;draw();load(1,true);}));
  };
  const close = () => {
    const previous=selected; requestVersion++;selected='';detailData=null;reader.removeAttribute('aria-busy');reader.innerHTML='<div class="empty">เลือกเสาจากรายการเพื่อดูข้อมูล</div>';draw();
    const button=Array.from(root.querySelectorAll('[data-pole-detail]')).find(b=>b.dataset.poleDetail===previous);button?.focus({preventScroll:true});window.scrollTo({top:listScroll,behavior:'instant'});
  };
  const rank = (list,unit) => list.length ? `<ol class="pole-ranking">${list.map(x=>`<li><span>${esc(x.label)}</span><strong>${x.count} ${unit}</strong></li>`).join('')}</ol>` : '<p class="muted">ยังไม่มีข้อมูล</p>';
  const render = () => {
    const d=detailData,p=d.pole,r=d.reports,j=d.repairs;
    const duration=j.average_duration_ms==null?'ยังไม่มีข้อมูล':j.average_duration_ms<3600000?`${Math.max(1,Math.round(j.average_duration_ms/60000))} นาที`:`${(j.average_duration_ms/3600000).toFixed(1)} ชั่วโมง`;
    let body;
    if(detailTab==='summary') body=`<dl class="pole-summary-counts"><div><dt>ซ่อมเสร็จ</dt><dd>${j.completed} ครั้ง</dd></div><div><dt>เรื่องค้าง</dt><dd>${r.waiting+r.working} เรื่อง</dd></div></dl>
      <section><h3>อาการที่แจ้งบ่อย</h3>${rank(d.symptoms,'เรื่อง')}</section><dl class="pole-summary-lines"><div><dt>ซ่อมล่าสุด</dt><dd>${j.last_completed_at?date(j.last_completed_at):'ยังไม่มีประวัติ'}</dd></div><div><dt>แจ้งล่าสุด</dt><dd>${r.last_at?date(r.last_at):'ยังไม่มีเรื่องแจ้ง'}</dd></div><div><dt>เวลาซ่อมเฉลี่ย</dt><dd>${duration}<small>จากเริ่มงานถึงบันทึกซ่อมเสร็จ</small></dd></div><div><dt>เรื่องค้างแยกสถานะ</dt><dd class="pole-status-counts"><span class="badge waiting">รอรับ ${r.waiting}</span><span class="badge working">กำลังซ่อม ${r.working}</span></dd></div></dl>
      <details class="pole-disclosure"><summary>สาเหตุที่ซ่อมพบบ่อย</summary>${rank(d.causes,'ครั้ง')}</details><details class="pole-disclosure"><summary>ทะเบียนและพิกัด</summary><dl class="pole-registry"><div><dt>สถานะทะเบียน</dt><dd>${p.active?'เปิดใช้งาน':'ปิดใช้งาน'}</dd></div><div><dt>รุ่นโคม / ติดตั้ง</dt><dd>${esc(p.model||'ไม่ระบุรุ่น')} / ${esc(p.installed_at||'ไม่ระบุวันติดตั้ง')}</dd></div><div><dt>พิกัด</dt><dd>${p.lat!=null&&p.lng!=null?`${esc(p.lat)}, ${esc(p.lng)}`:'ยังไม่ระบุพิกัด'}</dd></div><div><dt>หมายเหตุ</dt><dd>${esc(p.notes||'ไม่มีหมายเหตุ')}</dd></div></dl></details>`;
    else if(detailTab==='repairs') body=`<h3>ประวัติงานซ่อม · ${j.total} งาน</h3>${d.jobs.length?`<div class="staff-card-list pole-repair-list">${d.jobs.map(poleRepairHistoryCard).join('')}</div>`:'<p class="empty">ยังไม่มีงานซ่อมในหน้านี้</p>'}`;
    else body=`<h3>เรื่องแจ้ง · ${r.total} เรื่อง</h3><p class="small muted">รวมเรื่องที่ยกเลิก ${r.canceled||0} เรื่อง</p>${d.complaints.length?d.complaints.map(report=>`<article class="pole-history-item"><div class="inline">${badge(report.status)}<span class="small">${date(report.created_at)}</span></div><details class="staff-card-details"><summary>ดูรายละเอียดเรื่องแจ้ง</summary><p>${esc(report.symptom)}</p><a href="/track?id=${esc(report.id)}" target="_blank" rel="noopener">ดูรายละเอียดเรื่อง ${uiIcon('external',16)}</a></details></article>`).join(''):'<p class="empty">ยังไม่มีเรื่องแจ้งในหน้านี้</p>'}`;
    const total=detailTab==='repairs'?j.total:r.total;
    reader.innerHTML=`<div class="pole-reader-heading"><div><h2 tabindex="-1" id="pole-reader-title">เสา ${esc(p.pole)}</h2><p>${esc(p.location||'ไม่ระบุตำแหน่ง')}</p></div>${state.role==='admin'?'<button type="button" class="button outline small" data-edit-pole>แก้ไขทะเบียน</button>':''}</div>
      <div class="pole-reader-tabs" role="group" aria-label="หมวดข้อมูลเสา">${[['summary','สรุป'],['repairs','ประวัติซ่อม'],['reports','เรื่องแจ้ง']].map(([key,label])=>`<button type="button" data-pole-tab="${key}" aria-pressed="${detailTab===key}">${label}</button>`).join('')}</div>
      <p class="small muted">สถิติจากข้อมูลที่เก็บในระบบ เรื่องแจ้งหลายเรื่องอาจรวมเป็นงานซ่อมเดียว</p><div class="pole-tab-content">${body}</div>
      ${detailTab!=='summary'&&total>d.pageSize?`<div class="pole-pagination"><button class="button outline small" data-page="${d.page-1}" ${d.page===1?'disabled':''}>ก่อนหน้า</button><span>หน้า ${d.page} / ${Math.ceil(total/d.pageSize)}</span><button class="button outline small" data-page="${d.page+1}" ${d.page*d.pageSize>=total?'disabled':''}>ถัดไป</button></div>`:''}
      ${state.role==='admin'&&!p.total_report_count&&!p.job_count&&!r.total&&!j.total?'<details class="pole-disclosure pole-danger"><summary>จัดการเสาที่ไม่มีประวัติ</summary><button class="button danger small" data-delete-pole>ลบเสา</button></details>':''}`;
    reader.querySelector('[data-edit-pole]')?.addEventListener('click',()=>poleForm(p));
    reader.querySelector('[data-delete-pole]')?.addEventListener('click',()=>deletePole(p));
    reader.querySelectorAll('[data-pole-tab]').forEach(b=>b.addEventListener('click',()=>{detailTab=b.dataset.poleTab;if(detailData.page!==1)load(1);else{render();reader.querySelector(`[data-pole-tab="${detailTab}"]`).focus({preventScroll:true});}}));
    reader.querySelectorAll('[data-page]').forEach(b=>b.addEventListener('click',()=>load(Number(b.dataset.page))));
  };
  const load = async (page=1,focus=false) => {
    const version=++requestVersion,pole=selected;
    reader.setAttribute('aria-busy','true');
    reader.innerHTML=`<button class="button ghost small" data-pole-close>${uiIcon('arrowLeft',18)} กลับรายการเสา</button>${skeleton('card', 'กำลังโหลดข้อมูลเสา')}`;
    reader.querySelector('[data-pole-close]').addEventListener('click',close);
    try{
      const data=await api(`/api/staff/poles/${encodeURIComponent(pole)}?page=${page}`);
      if(version!==requestVersion||!root.isConnected||selected!==pole)return;
      detailData=data;
      const row=rows.find(p=>p.pole===pole);if(row){row.open_count=data.reports.waiting+data.reports.working;row.repair_count=data.repairs.completed;draw();}
      render();
      if(focus)reader.querySelector('h2').focus({preventScroll:true});
      else if(!focus)reader.querySelector(`[data-pole-tab="${detailTab}"]`)?.focus({preventScroll:true});
    }catch(error){if(version!==requestVersion||!root.isConnected)return;reader.innerHTML=`<button class="button ghost small" data-pole-close>${uiIcon('arrowLeft',18)} กลับรายการเสา</button><p class="field-error" role="alert">${esc(error.message)}</p><button class="button outline" data-retry>ลองอีกครั้ง</button>`;reader.querySelector('[data-pole-close]').addEventListener('click',close);reader.querySelector('[data-retry]').addEventListener('click',()=>load(page,focus));}
    finally{if(version===requestVersion)reader.removeAttribute('aria-busy');}
  };
  $('#pole-filter').value=state.poleQuery||'';
  $('#pole-filter').addEventListener('input',()=>{state.poleQuery=$('#pole-filter').value;listPage=1;saveFilters();draw();});
  $('#new-pole')?.addEventListener('click',()=>poleForm());draw();
}

function deletePole(p) {
  const target = dialog(`<h2 id="dialog-title">ลบเสา ${esc(p.pole)}?</h2><p class="muted">ลบข้อมูลเสานี้ถาวร เสาที่มีเรื่องแจ้งหรืองานซ่อมจะลบไม่ได้และควรปิดใช้แทน</p><form id="delete-pole-form"><div class="field"><label for="confirm-pole">พิมพ์ ${esc(p.pole)} เพื่อยืนยัน</label><input class="input number" id="confirm-pole" name="confirm" required autocomplete="off" spellcheck="false"></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button danger" type="submit">ลบเสาถาวร</button></div></form>`);
  target.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault(); const form = e.currentTarget, button = form.querySelector('[type=submit]'); button.disabled = true;
    try { await api(`/api/admin/poles/${p.pole}`, { method: 'DELETE', body: JSON.stringify({ confirm: control(form, 'confirm').value }) }); toast(`ลบเสา ${p.pole} แล้ว`); await loadWorkspace(); }
    catch (error) { formError(form, error); button.disabled = false; }
  });
}
function poleForm(p = {}) {
  if (!p.pole) return bulkPoleForm();
  const editing = !!p.pole;
  const target = dialog(`<h2 id="dialog-title">${editing ? `แก้ไขเสา ${esc(p.pole)}` : 'เพิ่มเสาใหม่'}</h2><form id="pole-form" class="staff-form"><div class="field"><label for="edit-pole">หมายเลขเสา</label><input class="input number" id="edit-pole" name="pole" required pattern="T[0-9]{4}" maxlength="5" value="${esc(p.pole || '')}" ${editing ? 'readonly' : ''}></div><div class="field"><label for="edit-location">ตำแหน่ง</label><input class="input" id="edit-location" name="location" value="${esc(p.location || '')}"></div><div class="field"><label for="edit-lat">ละติจูด</label><input class="input" id="edit-lat" name="lat" type="number" step="any" value="${p.lat ?? ''}"></div><div class="field"><label for="edit-lng">ลองจิจูด</label><input class="input" id="edit-lng" name="lng" type="number" step="any" value="${p.lng ?? ''}"></div><div class="field"><label for="edit-model">รุ่นโคม</label><input class="input" id="edit-model" name="model" value="${esc(p.model || '')}"></div><div class="field"><label for="edit-installed">ติดตั้งเมื่อ</label><input class="input" id="edit-installed" name="installedAt" value="${esc(p.installed_at || '')}"></div><div class="field full"><label for="edit-notes">บันทึก</label><textarea id="edit-notes" name="notes" rows="2">${esc(p.notes || '')}</textarea></div><label class="inline full"><input name="active" type="checkbox" ${p.active === 0 ? '' : 'checked'}> เปิดใช้เสานี้</label><div class="field-error full" data-error role="alert"></div><div class="dialog-actions full"><button type="button" class="button outline" data-close>กลับ</button><button class="button primary">บันทึกเสา</button></div></form>`);
  target.querySelector('form').addEventListener('submit', event => submitStaffForm(event, f => action('/api/admin/poles', { pole: control(f, 'pole').value.toUpperCase(), location: control(f, 'location').value, lat: control(f, 'lat').value, lng: control(f, 'lng').value, model: control(f, 'model').value, installedAt: control(f, 'installedAt').value, notes: control(f, 'notes').value, active: control(f, 'active').checked }, 'บันทึกข้อมูลเสาแล้ว'), formError));
}

function bulkPoleForm() {
  const target = dialog(`<h2 id="dialog-title">เพิ่มหลายเสา</h2><p class="muted">พิมพ์ตัวเลขคั่นด้วยเว้นวรรค จุลภาค หรือขึ้นบรรทัดใหม่ ระบบจะเติม T และเลขศูนย์ให้เอง สูงสุดครั้งละ 100 เสา</p><form id="bulk-pole-form"><div class="field"><label for="bulk-poles">หมายเลขเสา</label><textarea class="input number" id="bulk-poles" name="poles" rows="5" autocomplete="off" spellcheck="false" placeholder="1, 2, 3" required aria-describedby="bulk-pole-preview"></textarea></div><div id="bulk-pole-preview" class="bulk-pole-preview" role="status">ตัวอย่าง: 1, 2, 3 → T0001, T0002, T0003</div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button type="submit" class="button action-pill action-pill-add"><span class="action-pill-plus" aria-hidden="true">+</span> เพิ่มเสา</button></div></form>`);
  const form = target.querySelector('form'), input = control(form, 'poles'), preview = target.querySelector('#bulk-pole-preview');
  const update = () => {
    const result = parsePoleList(input.value);
    preview.textContent = result.invalid.length ? `เลขไม่ถูกต้อง: ${result.invalid.slice(0, 3).join(', ')}`
      : result.duplicates.length ? `มีเลขซ้ำ: ${result.duplicates.slice(0, 3).join(', ')}`
      : result.tooMany ? 'เพิ่มได้ไม่เกินครั้งละ 100 เสา'
      : result.poles.length ? `${result.poles.length} เสา: ${result.poles.slice(0, 12).join(', ')}${result.poles.length > 12 ? ' …' : ''}`
      : 'ตัวอย่าง: 1, 2, 3 → T0001, T0002, T0003';
    preview.dataset.invalid = String(!!(result.invalid.length || result.duplicates.length || result.tooMany));
  };
  input.addEventListener('input', update);
  form.addEventListener('submit', event => submitStaffForm(event, async () => {
    const result = parsePoleList(input.value);
    if (!result.poles.length) throw new Error('กรอกหมายเลขเสาอย่างน้อย 1 หมายเลข');
    if (result.invalid.length) throw new Error(`เลขเสาไม่ถูกต้อง: ${result.invalid.slice(0, 3).join(', ')}`);
    if (result.duplicates.length) throw new Error(`มีหมายเลขซ้ำในรายการ: ${result.duplicates.slice(0, 3).join(', ')}`);
    if (result.tooMany) throw new Error('เพิ่มได้ไม่เกินครั้งละ 100 เสา');
    await action('/api/admin/poles/batch', { poles: result.poles }, `เพิ่มเสา ${result.poles.length} เสาแล้ว`);
  }, formError));
}

async function lineSettings() {
  content(`<h1>แจ้งเตือน LINE OA</h1><p class="muted">แจ้งเรื่องใหม่เข้ากลุ่มเจ้าหน้าที่ โดยไม่ส่งข้อมูลติดต่อของผู้แจ้ง</p><div id="line-settings" class="line-settings">${skeleton('card', 'กำลังโหลดการตั้งค่า')}</div>`);
  const panel=$('#line-settings');
  try {
    const info=await api('/api/admin/line');
    if(state.tab!=='line'||!panel.isConnected)return;
    const selected=info.groups.find(group=>group.selected);
    const connection=(label,ready)=>`<div class="line-status-row"><span>${label}</span><strong class="line-status-pill ${ready?'is-ready':'is-missing'}">${ready?uiIcon('check',18):uiIcon('close',18)} ${ready?'พร้อมใช้งาน':'ยังไม่ได้ตั้งค่า'}</strong></div>`;
    let gmail={connected:false,oauthConfigured:false,sender:''};try{gmail=await api('/api/admin/gmail/status');}catch{}
    panel.innerHTML=`<section class="panel line-card line-connection"><h2 class="staff-card-title">รหัส OTP ทางอีเมล</h2><p>${gmail.connected?'Gmail เชื่อมต่อแล้ว':'Gmail ยังไม่ได้เชื่อมต่อ'}${gmail.sender?` · ${esc(gmail.sender)}`:''}</p><p class="muted">ต้องตั้งค่า OAuth client ID, client secret และคีย์เข้ารหัสเป็น Cloudflare Worker secrets ก่อน</p><form method="post" action="/api/admin/auth/gmail/start"><button class="button primary" type="submit" ${gmail.oauthConfigured?'':'disabled'}>เชื่อมบัญชี Gmail ผู้ส่ง OTP</button></form></section>
      <section class="panel line-card line-connection"><h2 class="staff-card-title">สถานะการเชื่อมต่อ LINE</h2><details class="staff-card-details"><summary>ดูรายละเอียดการเชื่อมต่อ</summary>${connection('Channel Access Token',info.tokenConfigured)}${connection('Channel Secret',info.secretConfigured)}<p class="line-secret-note">${uiIcon('lock',21)}<span>เก็บคีย์ทั้งสองรายการเป็น Cloudflare Worker Secrets เท่านั้น ไม่ต้องใส่ในหน้าเว็บ</span></p></details></section>
      <section class="panel line-card line-webhook"><h2 class="staff-card-title">ตั้งค่า Webhook</h2><details class="staff-card-details"><summary>ดู URL และวิธีตั้งค่า</summary><label for="line-webhook-url">Webhook URL สำหรับ LINE Developers</label><div class="line-webhook-field"><input class="input" id="line-webhook-url" value="${esc(info.webhookUrl)}" readonly><button type="button" class="button outline" id="line-copy-webhook" aria-label="คัดลอก Webhook URL">${uiIcon('copy',21)}</button></div><ol class="line-steps"><li>ตั้ง URL นี้และเปิด Use webhook ใน LINE Developers</li><li>เชิญ LINE OA เข้ากลุ่มเจ้าหน้าที่</li><li>ส่งข้อความหนึ่งครั้ง กลุ่มจะปรากฏด้านล่าง</li></ol></details></section>
      <section class="panel line-card line-groups"><h2 class="staff-card-title">กลุ่มที่พบ (${info.groups.length})</h2><details class="staff-card-details"><summary>ดูรายละเอียดและจัดการกลุ่ม</summary>${info.groups.length?`<div class="line-group-list">${info.groups.map(group=>`<div class="line-group ${group.selected?'is-selected':''}"><div><strong>${group.selected?'กลุ่มที่ใช้แจ้งเตือน':'กลุ่ม LINE'}</strong><span class="muted">รหัสลงท้าย ${esc(group.id.slice(-8))} · พบล่าสุด ${date(group.lastSeenAt)}</span></div>${group.selected?'<span class="line-current">ใช้อยู่</span>':`<button type="button" class="button outline" data-line-group="${esc(group.id)}">ใช้กลุ่มนี้</button>`}</div>`).join('')}</div>`:'<p class="empty">ยังไม่พบกลุ่ม ส่งข้อความในกลุ่ม LINE ที่มี OA แล้วกดโหลดใหม่</p>'}
      <div class="line-actions"><button type="button" class="button primary" id="line-test" ${!info.tokenConfigured||!selected?'disabled':''}>ส่งข้อความทดสอบ</button><button type="button" class="button outline" id="line-refresh">${uiIcon('refresh',20)} โหลดกลุ่มใหม่</button>${selected?'<button type="button" class="button outline line-stop" id="line-stop">หยุดแจ้งเตือน</button>':''}</div><p class="muted line-footnote">เมื่อเชื่อมต่อแล้ว ระบบจะส่งเฉพาะเรื่องใหม่ที่ประชาชนแจ้งหลังจากนี้</p></details></section>`;
    panel.querySelector('#line-copy-webhook').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(info.webhookUrl);toast('คัดลอก Webhook URL แล้ว');}catch{panel.querySelector('#line-webhook-url').select();toast('คัดลอกไม่ได้ กรุณาคัดลอก URL จากช่องด้านบน');}});
    panel.querySelector('#line-refresh').addEventListener('click',lineSettings);
    panel.querySelectorAll('[data-line-group]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      try { await post('/api/admin/line/select',{groupId:button.dataset.lineGroup}); toast('เลือกกลุ่ม LINE แล้ว'); lineSettings(); }
      catch(error) { toast(error.message); button.disabled=false; }
    }));
    panel.querySelector('#line-stop')?.addEventListener('click',async event=>{
      const button=event.currentTarget;button.disabled=true;
      try { await post('/api/admin/line/select',{groupId:null}); toast('หยุดแจ้งเตือน LINE แล้ว'); lineSettings(); }
      catch(error) { toast(error.message);button.disabled=false; }
    });
    panel.querySelector('#line-test').addEventListener('click',async event=>{
      const button=event.currentTarget;button.disabled=true;
      try { await post('/api/admin/line/test'); toast('LINE รับข้อความทดสอบแล้ว กรุณาตรวจในกลุ่ม'); }
      catch(error) { toast(error.message); }
      finally { button.disabled=false; }
    });
  } catch(error) { if(state.tab==='line'&&panel.isConnected)showError(panel,error); }
}

function users() {
  if (state.role !== 'admin') return;
  const d = state.data;
  const pending = d.registrations.filter(r => r.status === 'pending');
  const userRows = d.users.map(u => `<article class="panel staff-record-card" data-search="${esc(`${u.username} ${u.display_name}`.toLowerCase())}"><header class="staff-record-head"><div><h2>${esc(u.username)}</h2>${u.display_name && u.display_name !== u.username ? `<span class="small muted">${esc(u.display_name)}</span>` : ''}</div>${u.active ? '<span class="status-note">ใช้งานได้</span>' : '<span class="danger-note">ยังไม่เปิดใช้</span>'}</header><div class="account-card-body"><p>บทบาท: ${u.role === 'admin' ? 'ผู้ดูแล' : 'ช่าง'}</p><div class="actions"><button class="button outline small" data-edit-user="${esc(u.id)}">แก้ไข</button>${u.id !== d.user.id ? `<button class="button ghost small" data-reset="${esc(u.id)}">ตั้งรหัสใหม่</button>${u.report_count || u.job_count ? '<span class="small muted">มีประวัติงาน · ปิดใช้ในหน้าแก้ไข</span>' : `<button class="button danger small" data-delete-user="${esc(u.id)}">ลบบัญชี</button>`}` : '<span class="small muted">บัญชีที่กำลังใช้</span>'}</div></div></article>`).join('');
  content(`<h1>บัญชีผู้ใช้</h1><p class="muted">จัดการบทบาท การเปิดใช้งาน และรหัสผ่านของแต่ละบัญชี</p>
    <section class="staff-section"><h2>คำขอสมัคร ${pending.length} รายการ</h2>${pending.length ? `<div class="staff-card-list">${pending.map(r => `<article class="panel staff-record-card"><header class="staff-record-head"><div><h3>${esc(r.username)}</h3><p>${esc(r.display_name)}</p></div><span class="badge wait">รออนุมัติ</span></header><div class="account-card-body"><p>${esc(r.requested_role)} · ติดต่อ: ${esc(r.contact)} · ${date(r.requested_at)}</p><div class="actions"><button class="button primary small" data-approve="${esc(r.id)}">อนุมัติ</button><button class="button outline small" data-reject="${esc(r.id)}">ปฏิเสธ</button></div></div></article>`).join('')}</div>` : '<div class="empty">ไม่มีคำขอใหม่</div>'}</section>
    <section class="staff-section"><div class="section-head"><h2>บัญชีทั้งหมด</h2><button class="button primary" id="new-user" type="button">เพิ่มบัญชี</button></div><p class="small muted">บัญชีที่มีประวัติงานจะลบไม่ได้ ให้ปิดใช้งานแทนเพื่อเก็บชื่อผู้รับงานไว้</p><div class="toolbar"><label class="eyeless" for="user-filter">ค้นหาบัญชี</label><input class="input" id="user-filter" type="search" placeholder="ค้นหาชื่อผู้ใช้หรือชื่อที่แสดง"><span class="small muted" id="user-count" role="status">${d.users.length} บัญชี</span></div><div class="staff-card-list" id="user-rows">${userRows}</div><button class="button ghost" id="self-password" style="margin-top:16px">เปลี่ยนรหัสผ่านของฉัน</button></section>`);
  document.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', () => review(b.dataset.approve, 'approved')));
  document.querySelectorAll('[data-reject]').forEach(b => b.addEventListener('click', () => review(b.dataset.reject, 'rejected')));
  document.querySelectorAll('[data-edit-user]').forEach(b => b.addEventListener('click', () => editUser(d.users.find(u => u.id === b.dataset.editUser))));
  document.querySelectorAll('[data-reset]').forEach(b => b.addEventListener('click', () => resetUser(d.users.find(u => u.id === b.dataset.reset))));
  document.querySelectorAll('[data-reset]').forEach(b=>{const u=d.users.find(item=>item.id===b.dataset.reset);if(!u?.mfa_enabled)return;const button=document.createElement('button');button.type='button';button.className='button ghost small';button.textContent='กู้ Authenticator';button.addEventListener('click',()=>resetAuthenticatorDialog(u));b.insertAdjacentElement('afterend',button);});
  document.querySelectorAll('[data-delete-user]').forEach(b => b.addEventListener('click', () => deleteUser(d.users.find(u => u.id === b.dataset.deleteUser))));
  $('#new-user').addEventListener('click', createUser);
  $('#user-filter').value = state.userQuery || '';
  const filterUsers = event => { state.userQuery = event.currentTarget.value; saveFilters(); const query = event.currentTarget.value.trim().toLowerCase(); let shown = 0; document.querySelectorAll('#user-rows > article').forEach(row => { row.hidden = !row.dataset.search.includes(query); if (!row.hidden) shown++; }); $('#user-count').textContent = `พบ ${shown} จาก ${d.users.length} บัญชี`; }; $('#user-filter').addEventListener('input', filterUsers); filterUsers({currentTarget:$('#user-filter')});
  $('#self-password').addEventListener('click', () => changePasswordPage(d.user));
}
function review(id, decision) {
  const target = dialog(`<h2 id="dialog-title">${decision === 'approved' ? 'อนุมัติ' : 'ปฏิเสธ'}คำขอนี้?</h2><form id="review-form"><div class="field"><label for="review-reason">เหตุผล (ถ้ามี)</label><textarea id="review-reason" name="reason" rows="2"></textarea></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button ${decision === 'approved' ? 'primary' : 'danger'}">ยืนยัน</button></div></form>`);
  target.querySelector('form').addEventListener('submit', event => submitStaffForm(event, form => action(`/api/admin/registrations/${id}/review`, { decision, reason: control(form, 'reason').value }, 'บันทึกผลคำขอแล้ว'), formError));
}
function editUser(u) {
  const target = dialog(`<h2 id="dialog-title">แก้ไขบัญชี ${esc(u.username)}</h2><form id="user-form"><div class="field"><label for="user-name">ชื่อที่แสดง</label><input class="input" id="user-name" name="name" value="${esc(u.display_name)}" required></div><div class="field"><label for="user-email">อีเมลรับ OTP</label><input class="input" id="user-email" name="email" type="email" value="${esc(u.email||'')}" autocomplete="email" required></div><div class="field"><label for="user-role">บทบาท</label><select id="user-role" name="role"><option value="technician" ${u.role === 'technician' ? 'selected' : ''}>ช่างไฟฟ้า</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>ผู้ดูแล</option></select></div><label class="inline"><input name="active" type="checkbox" ${u.active ? 'checked' : ''}> เปิดใช้งาน</label><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button primary">บันทึกบัญชี</button></div></form>`);
  target.querySelector('form').addEventListener('submit', event => submitStaffForm(event, f => action(`/api/admin/users/${u.id}`, { name: control(f, 'name').value,email:control(f,'email').value.trim(), role: control(f, 'role').value, active: control(f, 'active').checked }, 'บันทึกบัญชีแล้ว'), formError));
}
function createUser() {
  const target = dialog(`<h2 id="dialog-title">เพิ่มบัญชีผู้ใช้</h2><p class="muted">ระบบจะสร้างรหัสชั่วคราวให้หนึ่งครั้ง เจ้าของบัญชีต้องตั้งรหัสใหม่เมื่อเข้าสู่ระบบ</p><form id="create-user-form"><div class="field"><label for="create-username">ชื่อผู้ใช้</label><input class="input" id="create-username" name="username" required minlength="3" maxlength="40" pattern="[a-zA-Z0-9._-]{3,40}" autocomplete="off"></div><div class="field"><label for="create-name">ชื่อที่แสดง</label><input class="input" id="create-name" name="name" required maxlength="100"></div><div class="field"><label for="create-email">อีเมลรับ OTP</label><input class="input" id="create-email" name="email" type="email" autocomplete="email" required></div><div class="field"><label for="create-role">บทบาท</label><select id="create-role" name="role"><option value="technician">ช่างไฟฟ้า</option><option value="admin">ผู้ดูแล</option></select></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button primary" type="submit">สร้างบัญชี</button></div></form>`);
  target.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault(); const form = e.currentTarget, button = form.querySelector('[type=submit]'); button.disabled = true;
    try { const out = await post('/api/admin/users', { username: control(form, 'username').value.trim(), name: control(form, 'name').value.trim(),email:control(form,'email').value.trim(), role: control(form, 'role').value }); showTemporaryPassword(target, out.username, out.temporaryPassword, 'สร้างบัญชีแล้ว'); }
    catch (error) { formError(form, error); button.disabled = false; }
  });
}
function deleteUser(u) {
  const target = dialog(`<h2 id="dialog-title">ลบบัญชี ${esc(u.username)}?</h2><p class="muted">ลบบัญชีและคำขอสมัครของบัญชีนี้ถาวร บัญชีที่เกี่ยวข้องกับเรื่องแจ้งหรืองานซ่อมจะลบไม่ได้ ให้ปิดใช้งานแทน</p><form id="delete-user-form"><div class="field"><label for="confirm-user">พิมพ์ ${esc(u.username)} เพื่อยืนยัน</label><input class="input" id="confirm-user" name="confirm" required autocomplete="off" spellcheck="false"></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button danger" type="submit">ลบบัญชีถาวร</button></div></form>`);
  target.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault(); const form = e.currentTarget, button = form.querySelector('[type=submit]'); button.disabled = true;
    try { await api(`/api/admin/users/${u.id}`, { method: 'DELETE', body: JSON.stringify({ confirm: control(form, 'confirm').value }) }); toast(`ลบบัญชี ${u.username} แล้ว`); await loadWorkspace(); }
    catch (error) { formError(form, error); button.disabled = false; }
  });
}
function showTemporaryPassword(target, username, password, title, inactive = false) {
  target.innerHTML = `<h2 id="dialog-title">${title}: ${esc(username)}</h2><p class="danger-note">คัดลอกรหัสชั่วคราวก่อนปิดหน้านี้ ระบบจะไม่แสดงอีก${inactive ? ' บัญชีนี้ยังปิดใช้งานอยู่ ต้องเปิดใช้ในหน้าแก้ไขก่อนเข้าสู่ระบบ' : ''}</p><p class="track-link number" id="temporary-password">${esc(password)}</p><div class="dialog-actions"><button class="button outline" id="copy-password" type="button">คัดลอก</button><button class="button primary" data-close type="button">เสร็จแล้ว</button></div>`;
  target.querySelector('[data-close]').addEventListener('click', () => { target.close(); loadWorkspace(); });
  $('#copy-password').addEventListener('click', async () => { try { await navigator.clipboard.writeText(password); toast('คัดลอกรหัสแล้ว'); } catch { toast('คัดลอกไม่ได้ กรุณาเลือกข้อความด้านบน'); } });
}
function resetAuthenticatorDialog(u) {
  const target=dialog(`<h2 id="dialog-title">กู้ Authenticator ของ ${esc(u.username)}</h2><p>ตรวจสอบตัวตนเจ้าของบัญชีผ่านช่องทางที่เชื่อถือได้ก่อนดำเนินการ บัญชีจะออกจากระบบทุกอุปกรณ์และต้องตั้งค่า Authenticator ใหม่</p><form><div class="field"><label for="mfa-reset-reason">เหตุผลและวิธีตรวจสอบตัวตน</label><textarea id="mfa-reset-reason" name="reason" maxlength="500" required></textarea></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button type="submit" class="button danger">ยืนยันการกู้สิทธิ์</button></div></form>`);
  target.querySelector('form').addEventListener('submit',event=>submitStaffForm(event,form=>action(`/api/admin/users/${u.id}/reset-authenticator`,{reason:control(form,'reason').value},'กู้ Authenticator แล้ว'),formError));
}
function resetUser(u) {
  const target = dialog(`<h2 id="dialog-title">ตั้งรหัสใหม่ให้ ${esc(u.username)}</h2><p>ระบบจะสร้างรหัสชั่วคราว แสดงเพียงครั้งเดียว ส่งให้เจ้าของบัญชีผ่านช่องทางที่ตกลงกันไว้</p><div class="dialog-actions"><button class="button outline" data-close>กลับ</button><button class="button primary" id="confirm-reset">สร้างรหัสชั่วคราว</button></div>`);
  $('#confirm-reset').addEventListener('click', async () => { const button = $('#confirm-reset'); button.disabled = true; try { const out = await post(`/api/admin/users/${u.id}/reset-password`); showTemporaryPassword(target, u.username, out.temporaryPassword, 'ตั้งรหัสใหม่แล้ว', !u.active); } catch (error) { toast(error.message); button.disabled = false; } });
}

function messages() {
  content('<div id="staff-chat"></div>');
  stopChat = mountChat($('#staff-chat'), {user:state.data.user,role:state.role,workspace:state.data,notifications:state.data.notifications,onClose:()=>navigateTab(previousChatTab || (state.role==='admin'?'overview':'mywork'))});
}

function history() {
  const rows = state.data.jobs.filter(j => j.status === 2);
  content(`<h1>ประวัติซ่อม</h1><p class="muted">งานที่ซ่อมเสร็จในระบบใหม่นี้</p>${rows.length ? `<div class="repair-history-list">${rows.map(j => `<article class="repair-history-card"><header class="staff-record-head"><div><h2 class="number">${esc(j.pole)}</h2><time>${date(j.completed_at)}</time></div><span class="badge done">ซ่อมเสร็จ</span></header><details class="staff-card-details"><summary>ดูรายละเอียดการซ่อม</summary><dl><div><dt>สาเหตุ</dt><dd>${esc(j.cause || 'ยังไม่ระบุสาเหตุ')} ${esc(j.cause_detail)}</dd></div><div><dt>บันทึก</dt><dd>${esc(j.public_note || 'ไม่มีบันทึก')}</dd></div></dl>${state.role === 'admin' ? `<div class="actions"><button class="button outline" data-edit-history="${esc(j.id)}">แก้ไข</button></div>` : ''}</details></article>`).join('')}</div>` : '<div class="empty">ยังไม่มีประวัติซ่อมในระบบใหม่</div>'}`);
  document.querySelectorAll('[data-edit-history]').forEach(b => b.addEventListener('click', () => editHistory(rows.find(j => j.id === b.dataset.editHistory))));
}
function editHistory(j) {
  const target = dialog(`<h2 id="dialog-title">แก้ไขประวัติเสา ${esc(j.pole)}</h2><form id="history-form"><div class="field"><label for="history-cause">สาเหตุ</label><select id="history-cause" name="cause">${state.data.causes.map(c => `<option value="${esc(c)}" ${j.cause === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div><div class="field"><label for="history-detail">รายละเอียดสาเหตุ</label><textarea id="history-detail" name="causeDetail" rows="2">${esc(j.cause_detail)}</textarea></div><div class="field"><label for="history-note">บันทึกสาธารณะ</label><textarea id="history-note" name="note" rows="2">${esc(j.public_note)}</textarea></div><div class="field-error" data-error role="alert"></div><div class="dialog-actions"><button type="button" class="button outline" data-close>กลับ</button><button class="button primary">บันทึกการแก้ไข</button></div></form>`);
  target.querySelector('form').addEventListener('submit', event => submitStaffForm(event, f => action(`/api/admin/history/${j.id}`, { cause: control(f, 'cause').value, causeDetail: control(f, 'causeDetail').value, note: control(f, 'note').value }, 'แก้ไขประวัติแล้ว'), formError));
}


