import {generateSecret,verify,generateURI} from 'otplib';
import qrcode from 'qrcode-generator';
const enc=new TextEncoder(), dec=new TextDecoder();
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const b64=bytes=>btoa(String.fromCharCode(...bytes));
const unb64=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
async function key(env){
  let bytes;try{bytes=unb64(env.MFA_ENCRYPTION_KEY||'')}catch{}
  if(!bytes||bytes.length!==32){const e=new Error('ระบบยืนยันตัวตนยังไม่พร้อม');e.status=503;e.code='MFA_NOT_CONFIGURED';throw e;}
  return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
async function seal(env,secret){const iv=crypto.getRandomValues(new Uint8Array(12));const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(env),enc.encode(secret));return `${b64(iv)}.${b64(new Uint8Array(data))}`;}
async function open(env,value){const [iv,data]=value.split('.');return dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},await key(env),unb64(data)));}
const hash=async text=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(text))));
const fail=(status,code,message)=>Object.assign(new Error(message),{status,code});
export async function mfaSetup(env,user,password,helpers){
  const row=await helpers.one(env.DB,'SELECT password_hash,salt,iterations FROM users WHERE id=?',user.id);
  if(!row||!helpers.equalHex(await helpers.passwordHash(password,row.salt,row.iterations),row.password_hash))throw fail(401,'BAD_LOGIN','รหัสผ่านไม่ถูกต้อง');
  const current=await helpers.one(env.DB,'SELECT enabled FROM mfa_accounts WHERE user_id=?',user.id);
  if(current?.enabled)throw fail(409,'MFA_ENABLED','เปิดใช้แล้ว');
  const secret=generateSecret(),cipher=await seal(env,secret);
  await helpers.run(env.DB,`INSERT INTO mfa_accounts(user_id,secret_cipher,enabled,pending_expires_at) VALUES(?,?,0,?)
    ON CONFLICT(user_id) DO UPDATE SET secret_cipher=excluded.secret_cipher,pending_expires_at=excluded.pending_expires_at WHERE enabled=0`,user.id,cipher,Date.now()+600000);
  const uri=generateURI({issuer:'LightFix',label:user.username,secret});
  const qr=qrcode(0,'M');qr.addData(uri);qr.make();
  return {secret,qrData:qr.createDataURL(6,24)};
}
export async function mfaEnable(env,user,token,sessionHash,helpers){
  const row=await helpers.one(env.DB,'SELECT * FROM mfa_accounts WHERE user_id=?',user.id);
  if(!row||row.enabled||row.pending_expires_at<Date.now())throw fail(409,'MFA_SETUP_EXPIRED','กรุณาเริ่มตั้งค่าใหม่');
  if(!/^\d{6}$/.test(token)||!(await verify({secret:await open(env,row.secret_cipher),token})).valid)throw fail(401,'MFA_INVALID','รหัสยืนยันไม่ถูกต้อง');
  const codes=Array.from({length:8},()=>hex(crypto.getRandomValues(new Uint8Array(8))));
  const operation=crypto.randomUUID().replaceAll('-','');
  const statements=[env.DB.prepare(`INSERT INTO work_mutation_checks(operation_id,valid) VALUES(?,COALESCE((SELECT enabled=0 AND secret_cipher=? AND pending_expires_at>? FROM mfa_accounts WHERE user_id=?),0) AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?))`).bind(operation,row.secret_cipher,Date.now(),user.id,sessionHash,user.id,Date.now()),env.DB.prepare('UPDATE mfa_accounts SET enabled=1,last_step=? WHERE user_id=?').bind(Math.floor(Date.now()/30000),user.id),env.DB.prepare('UPDATE sessions SET mfa_verified=1 WHERE token_hash=? AND user_id=?').bind(sessionHash,user.id),...await Promise.all(codes.map(async code=>env.DB.prepare('INSERT INTO mfa_recovery_codes(user_id,code_hash) VALUES(?,?)').bind(user.id,await hash(code)))),env.DB.prepare('DELETE FROM work_mutation_checks WHERE operation_id=?').bind(operation)];
  try {await env.DB.batch(statements);} catch(error) {if(String(error.message).includes('work_revision_match'))throw fail(409,'MFA_SETUP_EXPIRED','กรุณาเริ่มตั้งค่าใหม่');throw error;}
  return {recoveryCodes:codes};
}
export async function mfaVerify(env,user,token,sessionHash,helpers){
  const row=await helpers.one(env.DB,'SELECT * FROM mfa_accounts WHERE user_id=? AND enabled=1',user.id);
  if(!row)throw fail(409,'MFA_NOT_ENABLED','ยังไม่ได้เปิดใช้');
  let claim;
  if(/^\d{6}$/.test(token)){
    const checked=await verify({secret:await open(env,row.secret_cipher),token});
    if(!checked.valid)throw fail(401,'MFA_INVALID','รหัสยืนยันไม่ถูกต้อง');
    const step=Math.floor(checked.epoch/30);
    claim={sql:'UPDATE mfa_accounts SET last_step=? WHERE user_id=? AND enabled=1 AND last_step<?',args:[step,user.id,step],checkSql:'SELECT 1 FROM mfa_accounts WHERE user_id=? AND enabled=1 AND last_step<?',checkArgs:[user.id,step]};
  }else if(/^[a-f0-9]{16}$/.test(token)){
    const codeHash=await hash(token);
    claim={sql:'DELETE FROM mfa_recovery_codes WHERE user_id=? AND code_hash=?',args:[user.id,codeHash],checkSql:'SELECT 1 FROM mfa_recovery_codes WHERE user_id=? AND code_hash=?',checkArgs:[user.id,codeHash]};
  }
  else throw fail(401,'MFA_INVALID','รหัสยืนยันไม่ถูกต้อง');
  const operation=crypto.randomUUID().replaceAll('-','');
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_mutation_checks(operation_id,valid) VALUES(?,COALESCE((${claim.checkSql}),0) AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?))`).bind(operation,...claim.checkArgs,sessionHash,user.id,Date.now()),
      env.DB.prepare(claim.sql).bind(...claim.args),
      env.DB.prepare('UPDATE sessions SET mfa_verified=1 WHERE token_hash=? AND user_id=?').bind(sessionHash,user.id),
      env.DB.prepare('DELETE FROM work_mutation_checks WHERE operation_id=?').bind(operation)
    ]);
  }catch(error){if(String(error.message).includes('work_revision_match'))throw fail(401,'MFA_INVALID','รหัสยืนยันไม่ถูกต้องหรือถูกใช้แล้ว');throw error;}
  return true;
}
