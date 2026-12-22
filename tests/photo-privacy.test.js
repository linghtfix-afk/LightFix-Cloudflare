import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/chat-fixture.js';

test('only an admin can hide a report photo and restore access',async()=>{
  const {request,sqlite,photos}=fixture(), id='c'.repeat(32), tech='2'.repeat(64), key='photo/test.png';
  sqlite.prepare('UPDATE reports SET before_photo_key=? WHERE id=?').run(key,id);
  photos.set(key,{bytes:new Uint8Array([137,80,78,71]),httpMetadata:{contentType:'image/png'}});
  const path=`/api/admin/reports/${id}/photo-privacy`, data={hideBefore:true,hideAfter:false,reason:'ข้อมูลส่วนตัวปรากฏในรูป'};
  assert.equal((await request(path,'POST',data,tech)).status,403);
  assert.equal((await request(path,'POST',{...data,reason:''})).status,400);
  assert.equal((await request(path,'POST',data)).status,200);
  assert.equal((await request(`/media/${id}/before`)).status,404);
  assert.equal((await request(`/api/reports/${id}`)).body.data.hasBefore,false);
  assert.equal(photos.has(key),true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='photo_privacy' AND entity_id=?").get(id).n,1);
  assert.equal((await request(path,'POST',{...data,hideBefore:false,reason:'แก้ไขแล้ว'})).status,200);
  const visible=await request(`/media/${id}/before`);
  assert.equal(visible.status,200);assert.equal(visible.headers.get('cache-control'),'no-store');
});
