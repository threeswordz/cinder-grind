import { UnprocessableEntityException } from '@nestjs/common';

import { validateLoginFields } from './login-input-fields';
import type { LoginInput, ValidationError } from './login-input-fields';
export type { LoginInput } from './login-input-fields';

export function parseLoginInput(body: unknown): LoginInput {
  const result = validateLoginFields(body);
  if (!result.ok) throw validationException(result.errors);
  return result.input;
}

function validationException(
  errors: ValidationError[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'VALIDATION_ERROR',
    detail: 'One or more fields are invalid.',
    errors,
  });
}
