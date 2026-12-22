import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {internals} from '../src/worker.js';
import {fixture} from './helpers/chat-fixture.js';

test('account limit applies across different browsers and networks',async()=>{
  const {DB,sqlite}=fixture();
  const env={DB,RATE_SALT:'test-only'};
  const salt=Buffer.from('0123456789abcdef').toString('base64');
  sqlite.prepare('UPDATE users SET password_hash=?,salt=? WHERE username=?').run(await internals.passwordHash('correct-password',salt),salt,'technician');
  const send=(i,password)=>worker.fetch(new Request('https://lightfix.example/api/auth/login',{
    method:'POST',headers:{'CF-Connecting-IP':`192.0.2.${i+1}`,cookie:`lf_login_device=${i.toString(16).padStart(32,'0')}`},
    body:JSON.stringify({username:'technician',role:'technician',password})
  }),env);
  for(let i=0;i<15;i++) assert.equal((await send(i,'incorrect')).status,401);
  assert.equal((await send(15,'correct-password')).status,429);
  sqlite.prepare('UPDATE rate_limits SET resets_at=0 WHERE hits>=15').run();
  assert.equal((await send(15,'correct-password')).status,200);
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='login' AND actor='technician'").get().n>0);
});

test('oversized bodies are rejected even when content-length is missing',async()=>{
  const {DB}=fixture();
  const request=new Request('https://lightfix.example/api/reports',{method:'POST',body:JSON.stringify({filler:'x'.repeat(2300000)})});
  const response=await worker.fetch(request,{DB,RATE_SALT:'test-only'});
  assert.equal(response.status,413);
});

test('worker sends browser security policy on asset responses',async()=>{
  const env={ASSETS:{fetch:async()=>new Response('<html></html>',{headers:{'content-type':'text/html'}})}};
  for(const path of ['/','/technician','/admin']){
    const response=await worker.fetch(new Request('https://lightfix.example'+path),env);
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  }
});
