import test from 'node:test';
import assert from 'node:assert/strict';
import {verifySchemaBytes,verifyHistoricalSchemaLayout} from '../uat/prototype-material-schema-proof.mjs';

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

const source=Buffer.from('model Test {\n  id String @id @default("a b")\n  value Decimal? @db.Decimal(18,4)\n  other Other @relation(fields:[id],references:[id])\n  // exact comment text\n  @@unique([id,value])\n}\n');
const formatted=Buffer.from('model Test {\n\n  id    String   @id @default("a b")\n  value Decimal? @db.Decimal(18, 4)\n  other Other @relation(fields: [id], references: [id])\n  // exact comment text\n  @@unique([id, value])\n}\n');
test('historical layout proof accepts only formatting of identical ordered declarations',()=>{
 assert.equal(verifyHistoricalSchemaLayout(source,source,CODE),'EXACT_BYTES');
 assert.equal(verifyHistoricalSchemaLayout(formatted,source,CODE),'LAYOUT_ONLY');
});
test('historical proof rejects changed fields, types, nullability, relations, defaults, strings and comments',()=>{
 for(const [a,b] of [['value Decimal?','value String?'],['Decimal?','Decimal'],['18, 4','18, 5'],['references: [id]','references: [other]'],['"a b"','"ab"'],['"a b"','"a  b"'],['// exact comment text','// exact  comment text'],['@@unique','@@index'],['id    String','idString'],['id    String','id\n String'],['  other Other','  added Other']]){
  const changed=Buffer.from(formatted.toString().replace(a,b));assert.notDeepEqual(changed,formatted);
  assert.throws(()=>verifyHistoricalSchemaLayout(changed,source,CODE),e=>e.safeCode===CODE&&JSON.stringify(e.evidence).length<300);
 }
});
test('historical proof refuses unknown syntax, invalid UTF-8 and comment/string shadowing',()=>{
 for(const changed of [Buffer.from(formatted.toString().replace('String','String#')),Buffer.concat([formatted,Buffer.from([255])]),Buffer.from(formatted.toString().replace('"a b"','"a b')),Buffer.from(formatted.toString().replace('// exact comment text','// exact comment text\n  extra Int'))])assert.throws(()=>verifyHistoricalSchemaLayout(changed,source,CODE),e=>e.safeCode===CODE);
});
test('historical whitespace admission does not weaken exact active-client proof',()=>{
 assert.throws(()=>verifySchemaBytes(formatted,source,'ACTIVE_CHANGED'),e=>e.safeCode==='ACTIVE_CHANGED');
});
