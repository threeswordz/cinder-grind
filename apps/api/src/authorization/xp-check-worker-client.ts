import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { createConnection, type Socket } from 'node:net';
import type { XpRootCheckCommand } from './xp-root-binding';

type CheckRequest = {
  companyId: string;
  sessionToken: string;
  csrfToken: string;
  childId: string;
  command: XpRootCheckCommand;
};

function unavailable() {
  return new ServiceUnavailableException({
    code: 'XP_CHECK_WORKER_HOLD',
    detail: 'The isolated receiving checker is unavailable.',
  });
}

export async function requestXpCheck(
  input: CheckRequest,
  connect: () => Socket = () => createConnection('/run/construction-erp-xp-check.sock'),
): Promise<void> {
  let status: string;
  try {
    status = await new Promise<string>((resolve, reject) => {
      const socket = connect();
      const timer = setTimeout(() => socket.destroy(unavailable()), 32_000);
      let reply = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        reply += chunk;
        if (reply.length > 64) socket.destroy(unavailable());
      });
      socket.once('error', reject);
      socket.once('close', (failed) => {
        clearTimeout(timer);
        if (!failed) reject(unavailable());
      });
      socket.once('end', () => resolve(reply));
      socket.once('connect', () => socket.end(JSON.stringify(input)));
    });
  } catch {
    throw unavailable();
  }
  if (status === 'XP_CHECK_WORKER_DENIED\n') {
    throw new ForbiddenException({ code: 'XP_CHECK_CAPABILITY_DENIED' });
  }
  if (status !== 'XP_CHECK_WORKER_COMMITTED\n') throw unavailable();
}
