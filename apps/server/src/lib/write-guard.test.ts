import { describe, expect, it } from 'vitest';
import { writeRefusal } from './write-guard.js';

const json = { 'content-type': 'application/json', host: 'git.example.com' };

function refusal(method: string, headers: Record<string, string>, writeAccess = true) {
  return writeRefusal({ method, url: '/api/repos', headers }, writeAccess);
}

describe('writeRefusal', () => {
  it('lets reads and git’s own endpoints through', () => {
    expect(refusal('GET', {}, false)).toBeNull();
    expect(refusal('HEAD', {}, false)).toBeNull();
    expect(
      writeRefusal({ method: 'POST', url: '/demo.git/git-receive-pack', headers: {} }, false),
    ).toBeNull();
  });

  it('refuses every write when writing is off', () => {
    expect(refusal('POST', json, false)?.statusCode).toBe(403);
    expect(refusal('DELETE', {}, false)?.code).toBe('forbidden');
  });

  it('takes writes from the same origin, or from clients that are not browsers', () => {
    expect(refusal('POST', { ...json, 'sec-fetch-site': 'same-origin' })).toBeNull();
    expect(refusal('POST', { ...json, origin: 'https://git.example.com' })).toBeNull();
    expect(refusal('POST', json)).toBeNull();
    expect(refusal('DELETE', { 'sec-fetch-site': 'same-origin' })).toBeNull();
  });

  it('refuses writes from other sites', () => {
    for (const site of ['cross-site', 'same-site']) {
      expect(refusal('POST', { ...json, 'sec-fetch-site': site })?.code).toBe('cross_site');
    }
    expect(refusal('POST', { ...json, origin: 'https://evil.example' })?.code).toBe('cross_site');
    expect(refusal('POST', { ...json, origin: 'null' })?.code).toBe('cross_site');
    expect(
      refusal('DELETE', { origin: 'https://evil.example', host: 'git.example.com' })?.code,
    ).toBe('cross_site');
    // Sec-Fetch-Site wins: a proxy may have rewritten Host.
    expect(
      refusal('POST', {
        ...json,
        'sec-fetch-site': 'same-origin',
        origin: 'http://localhost:5174',
      }),
    ).toBeNull();
  });

  it('wants bodies as JSON', () => {
    expect(refusal('POST', { host: 'x' })?.statusCode).toBe(415);
    expect(refusal('POST', { 'content-type': 'text/plain' })?.statusCode).toBe(415);
    expect(
      refusal('PUT', { 'content-type': 'application/x-www-form-urlencoded' })?.statusCode,
    ).toBe(415);
    expect(refusal('POST', { 'content-type': 'Application/JSON; charset=utf-8' })).toBeNull();
  });
});
