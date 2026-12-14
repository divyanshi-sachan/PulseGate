import { describe, expect, it } from 'vitest';
import { AdminClientError, createAdminClient } from '../src/admin-client.ts';

const TOKEN = 'tok_super_secret_value_0123456789abcdef';

describe('admin client transport (ADR-0070)', () => {
  it('refuses plain http to a non-loopback host without leaking the token', () => {
    for (const url of ['http://admin.example:9090', 'http://10.0.0.5:9090']) {
      let message = '';
      try {
        createAdminClient({ url, token: TOKEN, allowInsecure: false });
      } catch (error) {
        expect(error).toBeInstanceOf(AdminClientError);
        message = (error as Error).message;
      }
      expect(message).toMatch(/plain http/);
      expect(message).not.toContain(TOKEN);
    }
  });

  it('allows loopback http, https, and the explicit opt-in', () => {
    for (const url of ['http://127.0.0.1:9090', 'http://localhost:9090', 'http://[::1]:9090']) {
      expect(() => createAdminClient({ url, token: TOKEN, allowInsecure: false })).not.toThrow();
    }
    expect(() =>
      createAdminClient({ url: 'https://admin.example', token: TOKEN, allowInsecure: false }),
    ).not.toThrow();
    expect(() =>
      createAdminClient({ url: 'http://admin.example:9090', token: TOKEN, allowInsecure: true }),
    ).not.toThrow();
  });
});
