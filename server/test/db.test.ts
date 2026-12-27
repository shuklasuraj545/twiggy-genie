import { EventEmitter } from 'node:events';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { attachPoolErrorHandler } from '../src/db/client.js';

describe('database pool error handling', () => {
  it('handles idle pool errors without throwing and never logs the database link', () => {
    const fakePool = new EventEmitter() as unknown as Pool;
    const logs: string[] = [];

    attachPoolErrorHandler(fakePool, (msg) => {
      logs.push(msg);
    });

    const err = Object.assign(
      new Error('read ECONNRESET postgres://user:secret@host/db'),
      { code: 'ECONNRESET' },
    );

    expect(() => fakePool.emit('error', err)).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('ECONNRESET');
    expect(logs[0]).not.toContain('postgres://');
    expect(logs[0]).not.toContain('secret');
  });
});
