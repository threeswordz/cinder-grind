import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {GUARDS_METADATA,MODULE_METADATA,METHOD_METADATA} from '@nestjs/common/constants';
import {RequestMethod,UnprocessableEntityException} from '@nestjs/common';
import {AppModule} from '../app.module';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from './permission.guard';
import {REQUIRED_PERMISSIONS_KEY} from './permissions.decorator';
import {XpHeldRuntimeModule} from './xp-held-runtime.module';
import {XpProcurementController,XpInventoryController,xpCommandBody} from './xp-runtime.controller';

test('XP module remains unmounted and every held controller route requires permission metadata and mutation CSRF',()=>{
 const visited=new Set<unknown>();
 function walk(mod:unknown){
  if(typeof mod!=='function'||visited.has(mod))return;visited.add(mod);
  for(const item of Reflect.getMetadata(MODULE_METADATA.IMPORTS,mod)??[])walk(item);
 }
 walk(AppModule);assert(!visited.has(XpHeldRuntimeModule));
 for(const controller of [XpProcurementController,XpInventoryController]){
  const guards=Reflect.getMetadata(GUARDS_METADATA,controller);
  assert(guards.includes(AuthGuard));assert(guards.includes(PermissionGuard));
  for(const name of Object.getOwnPropertyNames(controller.prototype)){
   const method=Object.getOwnPropertyDescriptor(controller.prototype,name)?.value;
   if(typeof method!=='function')continue;
   const verb=Reflect.getMetadata(METHOD_METADATA,method);
   if(verb===undefined)continue;
   assert(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY,method)?.length>0,name);
   if(verb!==RequestMethod.GET)assert(Reflect.getMetadata(GUARDS_METADATA,method)?.includes(CsrfGuard),name);
  }
 }
});
test('XP HTTP input rejects caller authority, Project and unknown fields',()=>{
 const good={requestKey:'key',awardIds:[]};
 assert.equal(xpCommandBody(good,['requestKey','awardIds']),good);
 for(const extra of [{companyId:'other'},{projectId:'other'},{auth:{}},{permissions:[]}])
  assert.throws(()=>xpCommandBody({...good,...extra},['requestKey','awardIds']),UnprocessableEntityException);
 assert.throws(()=>xpCommandBody([],[]),UnprocessableEntityException);
});

test('consolidated draft edit rejects malformed award additions before reading authority or opening a transaction',async()=>{
 const controller=Object.create(XpProcurementController.prototype) as XpProcurementController;
 const orderId='71bd1a80-d4fa-42ca-9efc-d791e907af54';
 const awardId='7364406a-08b7-4215-b10f-7be013beaf71';
 const body={requestKey:orderId,expectedUpdatedAt:'2026-12-01T00:00:00.000Z'};
 for(const addAwardIds of [null,awardId,{awardId},Array(201).fill(awardId),[false]]){
  await assert.rejects(controller.edit({headers:{}},orderId,{...body,addAwardIds}),UnprocessableEntityException);
 }
});
