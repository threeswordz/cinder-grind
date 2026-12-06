import {createHash} from 'node:crypto';

// Never give large schema buffers to assert.deepEqual: its mismatch formatter
// can allocate a huge diff. Equality remains exact, including all whitespace.
export function verifySchemaBytes(actual,expected,code){
  if(!Buffer.isBuffer(actual)||!Buffer.isBuffer(expected))throw new TypeError('SCHEMA_BUFFER_REQUIRED');
  if(actual.equals(expected))return;
  let firstDifference=0;
  const limit=Math.min(actual.length,expected.length);
  while(firstDifference<limit&&actual[firstDifference]===expected[firstDifference])firstDifference++;
  const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
  const evidence={actualBytes:actual.length,expectedBytes:expected.length,firstDifference,
    actualSha256:sha256(actual),expectedSha256:sha256(expected)};
  throw Object.assign(new Error(code),{safeCode:code,evidence});
}
