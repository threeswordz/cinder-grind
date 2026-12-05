import test from 'node:test';
import assert from 'node:assert/strict';
import {verifySchemaBytes} from '../uat/prototype-material-schema-proof.mjs';

const CODE='MATERIAL_ARTIFACT_HISTORICAL_SCHEMA_MISMATCH';
test('schema proof accepts exact large buffers without formatting a diff',()=>{
  const expected=Buffer.alloc(280529,65);
  assert.doesNotThrow(()=>verifySchemaBytes(Buffer.from(expected),expected,CODE));
});
test('schema proof rejects large shifted, modified and truncated buffers with bounded evidence',()=>{
  const expected=Buffer.from('model Test { id String @id }\n'.repeat(8000));
  const changed=Buffer.from(expected);changed[100003]^=1;
  for(const [actual,offset] of [[Buffer.concat([Buffer.from(' '),expected]),0],[changed,100003],[expected.subarray(0,-1),expected.length-1]]){
    assert.throws(()=>verifySchemaBytes(actual,expected,CODE),e=>{
      assert.equal(e.safeCode,CODE);assert.equal(e.evidence.firstDifference,offset);
      assert.equal(e.evidence.actualBytes,actual.length);assert.equal(e.evidence.expectedBytes,expected.length);
      assert.match(e.evidence.actualSha256,/^[a-f0-9]{64}$/);assert.notEqual(e.evidence.actualSha256,e.evidence.expectedSha256);
      assert.ok(JSON.stringify(e.evidence).length<300);assert.equal(e.message,CODE);
      return true;
    });
  }
});
test('active schema drift and non-buffer inputs are refused',()=>{
  const code='MATERIAL_ARTIFACT_ACTIVE_SCHEMA_CHANGED';
  assert.throws(()=>verifySchemaBytes(Buffer.from('a'),Buffer.from('b'),code),e=>e.safeCode===code);
  assert.throws(()=>verifySchemaBytes('a',Buffer.from('a'),code),/SCHEMA_BUFFER_REQUIRED/);
});
