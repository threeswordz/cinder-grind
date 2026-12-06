import { Injectable } from '@nestjs/common';
import { hashCredential, consumeCredentialCost, verifyCredential } from './password-credential';

@Injectable()
export class PasswordService {
  hash(password: string): Promise<string> {
    return hashCredential(password);
  }

  consumeVerificationCost(password: string): Promise<void> {
    return consumeCredentialCost(password);
  }

  verify(password: string, storedHash: string): Promise<boolean> {
    return verifyCredential(password, storedHash);
  }
}
