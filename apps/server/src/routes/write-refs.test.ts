import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testApp } from '../../test/app.js';
import { loadConfig } from '../config.js';
import { TestRepo, tempDir } from '../../test/repo.js';
import { git } from '../git/run.js';

const LOGIN = { AUTH_USERNAME: 'admin', AUTH_PASSWORD: 'correct horse' };
const AUTH = `Basic ${Buffer.from('admin:correct horse').toString('base64')}`;
const HEADERS = { authorization: AUTH, 'sec-fetch-site': 'same-origin' };

describe('branches and tags from the web', () => {
  let root: Awaited<ReturnType<typeof tempDir>>;
  let outside: Awaited<ReturnType<typeof tempDir>>;
  let app: FastifyInstance;
  let readOnly: FastifyInstance;
  let demo: TestRepo;
  let first: string;
  let second: string;

  beforeAll(async () => {
    root = await tempDir();
    outside = await tempDir('git-ui-worktree-');
    demo = await TestRepo.create(root.dir, 'demo');
    first = await demo.commit('First', { 'a.txt': 'a\n' });
    second = await demo.commit('Second', { 'b.txt': 'b\n' });
    await demo.run(['branch', 'feature', first]);
    await demo.run(['branch', 'group/inner', first]);
    await demo.tag('v1', 'Release one');
    await demo.run(['config', 'tag.gpgSign', 'true']);
    await demo.run(['worktree', 'add', '--quiet', path.join(outside.dir, 'wt'), '-b', 'in-use']);
    await git(root.dir, ['clone', '--quiet', '--bare', demo.path, 'bare.git']);

    const env = {
      ...LOGIN,
      WRITE_ACCESS: 'true',
      WRITE_NAME: 'Web User',
      WRITE_EMAIL: 'web@x.org',
    };
    app = await testApp(root.dir, env);
    readOnly = await testApp(root.dir, LOGIN);
  });

  afterAll(async () => {
    await app.close();
    await readOnly.close();
    await root.cleanup();
    await outside.cleanup();
  });

  const post = (url: string, payload: object, on = app, headers = HEADERS) =>
    on.inject({ method: 'POST', url, headers, payload });
  const del = (url: string, on = app, headers: Record<string, string> = HEADERS) =>
    on.inject({ method: 'DELETE', url, headers });
  const sha = (ref: string, repo = demo.path) =>
    git(repo, ['rev-parse', '--verify', '--quiet', ref]).then(
      (out) => out.trim(),
      () => null,
    );

  it('creates a branch from the default branch or any ref', async () => {
    const fromDefault = await post('/api/repos/demo/branches', { name: 'topic/one' });
    expect(fromDefault.statusCode).toBe(201);
    expect(fromDefault.json()).toEqual({ branch: { name: 'topic/one', sha: second } });
    const fromTag = await post('/api/repos/demo/branches', { name: 'from-tag', from: 'feature' });
    expect(fromTag.json().branch.sha).toBe(first);

    const list = await app.inject({ url: '/api/repos/demo/branches', headers: HEADERS });
    expect(list.json().branches.map((b: { name: string }) => b.name)).toContain('topic/one');
    expect(await sha('refs/heads/topic/one')).toBe(second);
  });

  it('works on bare repositories', async () => {
    const bare = path.join(root.dir, 'bare.git');
    expect((await post('/api/repos/bare/branches', { name: 'b2' })).statusCode).toBe(201);
    expect((await del(`/api/repos/bare/branches?name=b2&sha=${second}`)).statusCode).toBe(204);
    expect(await sha('refs/heads/b2', bare)).toBeNull();
  });

  it('never moves an existing branch, and refuses names that clash', async () => {
    const existing = await post('/api/repos/demo/branches', { name: 'feature', from: 'main' });
    expect(existing.statusCode).toBe(409);
    expect(existing.json().error.code).toBe('conflict');
    expect(await sha('refs/heads/feature')).toBe(first);

    for (const name of ['feature/sub', 'group']) {
      const res = await post('/api/repos/demo/branches', { name });
      expect(res.statusCode, name).toBe(409);
      expect(res.json().error.message).toMatch(/clashes/);
    }
  });

  it('refuses names git or git-ui would not take', async () => {
    for (const name of ['a..b', 'HEAD', 'refs/heads/x', 'x.lock', '-x', 'a b', first, 'x/']) {
      const res = await post('/api/repos/demo/branches', { name });
      expect(res.statusCode, name).toBe(400);
    }
    expect((await post('/api/repos/demo/branches', { name: 'ok', from: 'nope' })).statusCode).toBe(
      404,
    );
  });

  it('deletes a branch only while it points where the page saw it', async () => {
    await demo.run(['branch', 'doomed', first]);
    const stale = await del(`/api/repos/demo/branches?name=doomed&sha=${second}`);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('stale');
    expect(await sha('refs/heads/doomed')).toBe(first);

    expect((await del(`/api/repos/demo/branches?name=doomed&sha=${first}`)).statusCode).toBe(204);
    expect(await sha('refs/heads/doomed')).toBeNull();
    expect((await del(`/api/repos/demo/branches?name=doomed&sha=${first}`)).statusCode).toBe(404);
  });

  it('only deletes the exact branch, not the ones below it', async () => {
    const res = await del(`/api/repos/demo/branches?name=group&sha=${first}`);
    expect(res.statusCode).toBe(404);
    expect(await sha('refs/heads/group/inner')).toBe(first);
  });

  it('never deletes the default branch or one checked out in a work tree', async () => {
    for (const name of ['main', 'in-use']) {
      const res = await del(`/api/repos/demo/branches?name=${name}&sha=${second}`);
      expect(res.statusCode, name).toBe(409);
      expect(res.json().error.code).toBe('protected');
      expect(await sha(`refs/heads/${name}`)).toBe(second);
    }
    const bare = await del(`/api/repos/bare/branches?name=main&sha=${second}`);
    expect(bare.json().error.code).toBe('protected');
  });

  it('creates lightweight and annotated tags, unsigned whatever the repository asks', async () => {
    const light = await post('/api/repos/demo/tags', { name: 'light', target: 'feature' });
    expect(light.json()).toEqual({ tag: { name: 'light', sha: first, annotated: false } });
    expect((await demo.run(['cat-file', '-t', 'light'])).trim()).toBe('commit');

    const annotated = await post('/api/repos/demo/tags', { name: 'v2', message: 'Release two\n' });
    expect(annotated.statusCode).toBe(201);
    expect(annotated.json().tag).toEqual({ name: 'v2', sha: second, annotated: true });
    const tag = await demo.run(['cat-file', 'tag', 'v2']);
    expect(tag).toMatch(/^tagger Web User <web@x\.org> /m);
    expect(tag).not.toContain('BEGIN PGP');
    expect(tag.trimEnd().endsWith('Release two')).toBe(true);

    const tags = await app.inject({ url: '/api/repos/demo/tags', headers: HEADERS });
    expect(tags.json().tags.find((t: { name: string }) => t.name === 'v2')).toMatchObject({
      sha: second,
      annotated: true,
      subject: 'Release two',
    });
    for (const payload of [{ name: 'v2' }, { name: 'v2', message: 'again' }]) {
      expect((await post('/api/repos/demo/tags', payload)).statusCode).toBe(409);
    }
  });

  it('deletes an annotated tag by the commit it points to', async () => {
    expect((await del(`/api/repos/demo/tags?name=v1&sha=${first}`)).statusCode).toBe(409);
    expect((await del(`/api/repos/demo/tags?name=v1&sha=${second}`)).statusCode).toBe(204);
    expect(await sha('refs/tags/v1')).toBeNull();
  });

  it('refuses all of it when writing is off or another site asks', async () => {
    expect((await post('/api/repos/demo/branches', { name: 'off' }, readOnly)).statusCode).toBe(
      403,
    );
    expect(
      (await del(`/api/repos/demo/branches?name=feature&sha=${first}`, readOnly)).statusCode,
    ).toBe(403);
    const evil = { authorization: AUTH, origin: 'https://evil.example', host: 'localhost' };
    expect(
      (await del(`/api/repos/demo/branches?name=feature&sha=${first}`, app, evil)).statusCode,
    ).toBe(403);
    expect(await sha('refs/heads/feature')).toBe(first);
    expect(await sha('refs/heads/off')).toBeNull();
  });
});

describe('who writes', () => {
  it('defaults to the login name, without characters git cannot take', () => {
    expect(loadConfig({ ...LOGIN }).identity).toEqual({ name: 'admin', email: 'admin@localhost' });
    expect(loadConfig({ AUTH_USERNAME: 'a <b>', AUTH_PASSWORD: 'x'.repeat(8) }).identity).toEqual({
      name: 'a b',
      email: 'ab@localhost',
    });
    expect(loadConfig({ WRITE_NAME: 'Ann', WRITE_EMAIL: 'ann@x.org' }).identity).toEqual({
      name: 'Ann',
      email: 'ann@x.org',
    });
    expect(() => loadConfig({ WRITE_EMAIL: 'a <b>' })).toThrow(/WRITE_EMAIL/);
  });
});
