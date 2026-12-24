import test from 'node:test';
import assert from 'node:assert/strict';
import {generate} from 'otplib';
import jsQR from 'jsqr';
import {GifReader} from 'omggif';
import worker,{internals} from '../src/worker.js';
import {fixture} from './helpers/chat-fixture.js';

test('authenticator enrollment, pending sessions, recovery code and enforcement',async()=>{
 const {DB,PHOTOS,sqlite}=fixture(), token='1'.repeat(64), salt=Buffer.from('0123456789abcdef').toString('base64');
 sqlite.prepare('UPDATE users SET password_hash=?,salt=? WHERE username=?').run(await internals.passwordHash('example-password-123',salt),salt,'admin');
 const env={DB,PHOTOS,RATE_SALT:'only-test',MFA_ENFORCE:'true',MFA_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64')};
 async function call(path,data,cookie=`lf_session=${token}`){const res=await worker.fetch(new Request('https://lightfix.example'+path,{method:data?'POST':'GET',headers:{cookie},...(data?{body:JSON.stringify(data)}:{})}),env);return {status:res.status,body:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};}
 assert.equal((await call('/api/admin/workspace')).status,403);
 const setup=await call('/api/admin/auth/mfa/setup',{password:'example-password-123'});assert.equal(setup.status,200);
 assert.match(setup.body.data.qrData,/^data:image\/gif;base64,/);
 const image=new GifReader(Buffer.from(setup.body.data.qrData.split(',')[1],'base64'));
 const pixels=new Uint8ClampedArray(image.width*image.height*4);image.decodeAndBlitFrameRGBA(0,pixels);
 const scanned=jsQR(pixels,image.width,image.height);assert.ok(scanned,'Authenticator QR should be readable');
 const otpUri=new URL(scanned.data);assert.equal(otpUri.protocol,'otpauth:');assert.equal(otpUri.searchParams.get('secret'),setup.body.data.secret);assert.equal(otpUri.searchParams.get('issuer'),'LightFix');
 const code=await generate({secret:setup.body.data.secret});
 const enabled=await call('/api/admin/auth/mfa/enable',{token:code});assert.equal(enabled.status,200);assert.equal(enabled.body.data.recoveryCodes.length,8);
 assert.equal((await call('/api/admin/workspace')).status,200);
 const login=await call('/api/admin/auth/login',{username:'admin',role:'admin',password:'example-password-123'},'');assert.equal(login.status,200);assert.equal(login.body.data.user.mfaRequired,true);
 assert.equal((await call('/api/admin/workspace',undefined,login.cookie)).status,403);
 assert.equal((await call('/api/admin/auth/mfa/verify',{token:code},login.cookie)).status,401);
 const recovery=enabled.body.data.recoveryCodes[0];
 assert.equal((await call('/api/admin/auth/mfa/verify',{token:recovery},login.cookie)).status,200);
 assert.equal((await call('/api/admin/workspace',undefined,login.cookie)).status,200);
 const login2=await call('/api/admin/auth/login',{username:'admin',role:'admin',password:'example-password-123'},'');
 assert.equal((await call('/api/admin/auth/mfa/verify',{token:recovery},login2.cookie)).status,401);
 assert.notEqual(sqlite.prepare("SELECT secret_cipher FROM mfa_accounts WHERE user_id=?").get('a'.repeat(32)).secret_cipher,setup.body.data.secret);
});

test('only a verified admin can reset another user authenticator, recording reason',async()=>{
 const {request,sqlite}=fixture(),admin='a'.repeat(32),tech='b'.repeat(32),adminToken='1'.repeat(64),techToken='2'.repeat(64);
 sqlite.prepare('INSERT INTO mfa_accounts(user_id,secret_cipher,enabled,pending_expires_at) VALUES(?,?,1,0)').run(admin,'encrypted');
 sqlite.prepare('INSERT INTO mfa_accounts(user_id,secret_cipher,enabled,pending_expires_at) VALUES(?,?,1,0)').run(tech,'encrypted');
 const path=`/api/admin/users/${tech}/reset-authenticator`;
 assert.equal((await request(path,'POST',{reason:'confirmed'},adminToken)).status,403);
 sqlite.prepare('UPDATE sessions SET mfa_verified=1').run();
 assert.equal((await request(path,'POST',{reason:'confirmed'},techToken)).status,403);
 assert.equal((await request(`/api/admin/users/${admin}/reset-authenticator`,'POST',{reason:'confirmed'},adminToken)).status,400);
 assert.equal((await request(path,'POST',{reason:'verified in person'},adminToken)).status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(tech).n,0);
 assert.equal(sqlite.prepare("SELECT detail FROM audit WHERE action='reset_authenticator'").get().detail,'verified in person');
});
