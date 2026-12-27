import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

import { ConflictException, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { type AuthenticatedUserContext } from '../auth/auth.types';
import { AdministrationService } from './administration.service';

import { PrismaService } from '../prisma/prisma.service';
import { NumberSequenceService } from './number-sequence.service';

test('number sequence preserves starting value and resets on a new month', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'SEQ-' + suffix,
        companyName: 'Number Sequence Integration Test',
      },
    });

    const sequence = await prisma.numberSequence.create({
      data: {
        companyId: company.id,
        entityType: 'PURCHASE_ORDER',
        sequenceCode: 'PO_' + suffix,
        formatTemplate: 'POYYMM-###',
        resetRule: 'MONTHLY',
        nextValue: 4,
      },
    });

    const service = new NumberSequenceService(prisma);

    assert.equal(
      await service.next(
        company.id,
        sequence.sequenceCode,
        new Date('2026-04-15T00:00:00Z'),
      ),
      'PO2604-004',
    );

    assert.equal(
      await service.next(
        company.id,
        sequence.sequenceCode,
        new Date('2026-04-20T00:00:00Z'),
      ),
      'PO2604-005',
    );

    assert.equal(
      await service.next(
        company.id,
        sequence.sequenceCode,
        new Date('2026-05-01T00:00:00Z'),
      ),
      'PO2605-001',
    );

    const invalidReserved = await prisma.numberSequence.create({
      data: {
        companyId: company.id,
        entityType: 'SUBCONTRACT_AGREEMENT',
        sequenceCode: 'SUBCONTRACT_AGREEMENT',
        formatTemplate: 'BAD-###',
        resetRule: 'NONE',
        nextValue: 1,
      },
    });
    await assert.rejects(
      () =>
        service.next(
          company.id,
          invalidReserved.sequenceCode,
          new Date('2026-05-01T00:00:00Z'),
        ),
      (error: unknown) => error instanceof ConflictException,
    );
    const unchangedReserved = await prisma.numberSequence.findUniqueOrThrow({
      where: { id: invalidReserved.id },
    });
    assert.equal(unchangedReserved.nextValue, 1);
    assert.equal(unchangedReserved.lastPeriodKey, null);

    const concurrentSequence = await prisma.numberSequence.create({
      data: {
        companyId: company.id,
        entityType: 'TEST_CONCURRENT',
        sequenceCode: 'CONCURRENT_' + suffix,
        formatTemplate: 'TYYMM-###',
        resetRule: 'MONTHLY',
        nextValue: 1,
      },
    });
    const concurrent = await Promise.all([
      service.next(
        company.id,
        concurrentSequence.sequenceCode,
        new Date('2026-06-01T00:00:00Z'),
      ),
      service.next(
        company.id,
        concurrentSequence.sequenceCode,
        new Date('2026-06-01T00:00:00Z'),
      ),
    ]);
    assert.deepEqual([...concurrent].sort(), ['T2606-001', 'T2606-002']);
    const concurrentStored = await prisma.numberSequence.findUniqueOrThrow({
      where: { id: concurrentSequence.id },
    });
    assert.equal(concurrentStored.lastPeriodKey, '202606');
    assert.equal(concurrentStored.nextValue, 3);

    const boundarySequence = await prisma.numberSequence.create({
      data: {
        companyId: company.id,
        entityType: 'TEST_PERIOD_BOUNDARY',
        sequenceCode: 'PERIOD_BOUNDARY_' + suffix,
        formatTemplate: 'BYYMM-###',
        resetRule: 'MONTHLY',
        nextValue: 1,
      },
    });
    assert.equal(
      await service.next(
        company.id,
        boundarySequence.sequenceCode,
        new Date('2026-07-01T00:00:00Z'),
      ),
      'B2607-001',
    );
    await assert.rejects(
      () =>
        service.next(
          company.id,
          boundarySequence.sequenceCode,
          new Date('2026-06-30T23:59:59Z'),
        ),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.getResponse() !== null &&
        (error.getResponse() as { code?: string }).code ===
          'NUMBER_SEQUENCE_PERIOD_REGRESSION',
      'an older-period waiter must not move the reset period backward',
    );
    assert.equal(
      await service.next(
        company.id,
        boundarySequence.sequenceCode,
        new Date('2026-07-01T00:00:01Z'),
      ),
      'B2607-002',
    );
    const boundaryStored = await prisma.numberSequence.findUniqueOrThrow({
      where: { id: boundarySequence.id },
    });
    assert.equal(boundaryStored.lastPeriodKey, '202607');
    assert.equal(boundaryStored.nextValue, 3);

    const stored = await prisma.numberSequence.findUniqueOrThrow({
      where: { id: sequence.id },
    });
    assert.equal(stored.lastPeriodKey, '202605');
    assert.equal(stored.nextValue, 2);
  } finally {
    await prisma.$disconnect();
  }
});


// Against disposable PostgreSQL, hold the issuer's actual row lock until the
// editor is visibly waiting. The prior unlocked eligibility check could read
// next_value=1, then overwrite the configuration after the first allocation.
test('unused sequence edits are scoped, audited and serialize with first issuance', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const suffix = randomUUID().slice(0,8);
    const company = await prisma.company.create({data:{companyCode:'SEQA-'+suffix,companyName:'Sequence Admin Integration'}});
    const foreign = await prisma.company.create({data:{companyCode:'SEQF-'+suffix,companyName:'Foreign Sequence Integration'}});
    const adminUser = await prisma.user.create({data:{companyId:company.id,email:'seq-'+suffix+'@example.com',displayName:'Fixture Admin',
      passwordHash:await new PasswordService().hash('Fixture-Password-2026!')}});
    const auth: AuthenticatedUserContext = {
      companyId:company.id,userId:adminUser.id,sessionId:randomUUID(),email:adminUser.email,displayName:adminUser.displayName,
      roleCodes:['SYS_ADMIN'],permissions:['admin.number_sequences.manage'],csrfTokenHash:'0'.repeat(64),
    };
    const allocator = new NumberSequenceService(prisma), service = new AdministrationService(prisma,new AuditService(prisma),allocator);
    const make = (companyId:string, sequenceCode:string) => prisma.numberSequence.create({
      data:{companyId,entityType:'TEST_SEQUENCE',sequenceCode,formatTemplate:'OLDYYMM-###',resetRule:'MONTHLY',nextValue:1}
    });
    const editable=await make(company.id,'EDIT_'+suffix);
    const reserved=await make(company.id,'PAYMENT');
    const foreignRow=await make(foreign.id,'FOREIGN_'+suffix);
    const raced=await make(company.id,'RACE_'+suffix);
    const list = await service.listNumberSequences(company.id);
    assert.equal(list.find(row=>row.id===editable.id)?.configurationEditable,true);
    assert.equal(list.find(row=>row.id===reserved.id)?.configurationEditable,false);
    assert.ok(!list.some(row=>row.id===foreignRow.id));
    await assert.rejects(service.updateNumberSequence({auth},foreignRow.id,{formatTemplate:'NEWYYMM-###'}),NotFoundException);
    await assert.rejects(service.updateNumberSequence({auth},reserved.id,{formatTemplate:'NEWYYMM-###'}),ConflictException);
    const changed=await service.updateNumberSequence({auth},editable.id,{formatTemplate:'NEWYYMM-###'});
    assert.equal(changed.formatTemplate,'NEWYYMM-###');
    assert.equal(changed.nextValue,1);
    assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityId:editable.id,action:'UPDATE'}}),1);
    assert.equal(await allocator.next(company.id,editable.sequenceCode,new Date('2026-04-15T00:00:00Z')),'NEW2604-001');
    assert.equal((await service.listNumberSequences(company.id)).find(row=>row.id===editable.id)?.configurationEditable,false);

    const pending: { edit?: Promise<{ok:true}|{ok:false;error:unknown}> } = {};
    await prisma.$transaction(async tx=>{
      assert.equal(await allocator.next(company.id,raced.sequenceCode,new Date('2026-04-15T00:00:00Z'),tx),'OLD2604-001');
      const rows=await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      const pid=rows[0]!.pid;
      pending.edit=service.updateNumberSequence({auth},raced.id,{formatTemplate:'NEWYYMM-###'})
        .then(()=>({ok:true as const}),error=>({ok:false as const,error}));
      let blocked=false;
      for(let i=0;i<100;i++){
        const observed=await prisma.$queryRaw<Array<{waiting:boolean}>>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity a WHERE ${pid}::int = ANY(pg_blocking_pids(a.pid))
        ) AS waiting`;
        if(observed[0]?.waiting){blocked=true;break;}
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.equal(blocked,true,'editor must reach the issuer row lock before release');
    },{timeout:15000});
    assert.ok(pending.edit);
    const result=await pending.edit;
    assert.equal(result.ok,false,'a concurrent first issuance must make edit ineligible');
    if(!result.ok) assert.ok(result.error instanceof ConflictException);
    const stored=await prisma.numberSequence.findUniqueOrThrow({where:{id:raced.id}});
    assert.equal(stored.formatTemplate,'OLDYYMM-###');
    assert.equal(stored.nextValue,2);
    assert.equal(stored.lastPeriodKey,'202604');
    assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityId:raced.id,action:'UPDATE'}}),0);
    assert.equal((await prisma.numberSequence.findUniqueOrThrow({where:{id:foreignRow.id}})).formatTemplate,'OLDYYMM-###');
  } finally {
    await prisma.$disconnect();
  }
});
