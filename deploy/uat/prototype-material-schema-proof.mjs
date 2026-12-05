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

// Prisma's generated schema can be laid out differently from its input.
// Admit only the same ordered lexical tokens on the same nonblank lines.
// Strings, comments, identifier/number boundaries and punctuation are exact;
// unknown syntax, invalid UTF-8 and changed line structure fail closed.
export function schemaLayoutTokens(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>2_000_000)throw Error('SCHEMA_LAYOUT_HOLD');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const token=/[ \t]+|\/\/[^\r\n]*|"(?:\\[^\r\n]|[^"\\\r\n])*"|[A-Za-z_][A-Za-z_0-9]*|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|@@|[ @()[\]{},.:=?]/y;
  const lines=[];
  for(const line of text.split(/\r?\n/)){
    const row=[];let offset=0;
    while(offset<line.length){
      token.lastIndex=offset;const m=token.exec(line);
      if(!m)throw Error('SCHEMA_LAYOUT_HOLD');
      offset=token.lastIndex;if(!/^[ \t]+$/.test(m[0]))row.push(m[0]);
    }
    if(row.length)lines.push(row);
  }
  if(!lines.length)throw Error('SCHEMA_LAYOUT_HOLD');
  return JSON.stringify(lines);
}
export function verifyHistoricalSchemaLayout(actual,expected,code){
  if(!Buffer.isBuffer(actual)||!Buffer.isBuffer(expected))throw new TypeError('SCHEMA_BUFFER_REQUIRED');
  if(actual.equals(expected))return 'EXACT_BYTES';
  try{if(schemaLayoutTokens(actual)===schemaLayoutTokens(expected))return 'LAYOUT_ONLY';}catch{/* retain bounded byte evidence */}
  verifySchemaBytes(actual,expected,code);
}
