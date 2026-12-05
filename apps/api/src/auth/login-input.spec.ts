import assert from 'node:assert/strict';
import test from 'node:test';
import { UnprocessableEntityException } from '@nestjs/common';

import { parseLoginInput } from './login-input';

test('login input accepts a valid email and password', () => {
  assert.deepEqual(
    parseLoginInput({
      email: 'user@example.com',
      password: 'example-password',
    }),
    {
      email: 'user@example.com',
      password: 'example-password',
    },
  );
});

test('login input rejects malformed fields with validation error', () => {
  assert.throws(
    () => parseLoginInput({ email: 'invalid', password: '' }),
    (error: unknown) => error instanceof UnprocessableEntityException,
  );
});


test('login parser denies inherited credentials and NUL emails using the existing 422 contract', () => {
  for (const body of [
    Object.create({ email: 'synthetic@example.invalid', password: 'synthetic-password' }),
    { email: 'synthetic\0@example.invalid', password: 'synthetic-password' },
  ]) {
    assert.throws(() => parseLoginInput(body), (error: unknown) =>
      error instanceof UnprocessableEntityException &&
      error.getStatus() === 422 &&
      (error.getResponse() as {code: string}).code === 'VALIDATION_ERROR');
  }
});
