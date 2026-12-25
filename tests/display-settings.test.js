import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/chat-fixture.js';

test('display settings are shared but only admins may change them',async()=>{
  const {request}=fixture(), tech='2'.repeat(64);
  assert.deepEqual((await request('/api/display-settings')).body.data,{groupReports:false,showCancel:false,showPhotoControls:true});
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'groupReports',value:true},tech)).status,403);
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'groupReports',value:'true'})).status,400);
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'groupReports',value:true})).status,200);
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'showCancel',value:true})).status,200);
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'showPhotoControls',value:false},tech)).status,403);
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'showPhotoControls',value:false})).status,200);
  assert.deepEqual((await request('/api/display-settings','GET',undefined,tech)).body.data,{groupReports:true,showCancel:true,showPhotoControls:false});
});

test('staff workspace remains available before settings migration and rejects changes clearly',async()=>{
  const {request,sqlite}=fixture();
  sqlite.exec('DROP TABLE display_settings');
  const workspace=await request('/api/admin/workspace');
  assert.equal(workspace.status,200);
  assert.deepEqual(workspace.body.data.displaySettings,{groupReports:true,showCancel:false,showPhotoControls:true});
  assert.equal((await request('/api/admin/display-settings','POST',{setting:'showCancel',value:true})).status,503);
});
