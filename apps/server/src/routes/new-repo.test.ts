import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { testApp } from '../../test/app.js';
import { TestRepo, tempDir } from '../../test/repo.js';
import { git } from '../git/run.js';

const LOGIN = { AUTH_USERNAME: 'admin', AUTH_PASSWORD: 'correct horse' };
const AUTH = `Basic ${Buffer.from('admin:correct horse').toString('base64')}`;
const SAME_ORIGIN = { authorization: AUTH, 'sec-fetch-site': 'same-origin' };

describe('new repositories', () => {
  let root: Awaited<ReturnType<typeof tempDir>>;
  let app: FastifyInstance;
  let readOnly: FastifyInstance;

  beforeAll(async () => {
    root = await tempDir();
    await (await TestRepo.create(root.dir, 'demo')).commit('One', { 'a.txt': 'a\n' });
    await mkdir(path.join(root.dir, 'notes.git'));
    app = await testApp(root.dir, { ...LOGIN, WRITE_ACCESS: 'true' });
    readOnly = await testApp(root.dir, LOGIN);
  });

  afterAll(async () => {
    await app.close();
    await readOnly.close();
    await root.cleanup();
  });

  const create = (body: unknown, headers: Record<string, string> = SAME_ORIGIN, on = app) =>
    on.inject({ method: 'POST', url: '/api/repos', headers, payload: body as object });

  it('tells the web app whether writing is on', async () => {
    const headers = { authorization: AUTH };
    expect((await app.inject({ url: '/api/settings', headers })).json()).toEqual({
      writeAccess: true,
    });
    expect((await readOnly.inject({ url: '/api/settings', headers })).json()).toEqual({
      writeAccess: false,
    });
  });

  it('creates an empty bare repository without sample hooks', async () => {
    const res = await create({ name: 'fresh', description: 'A new\nproject ' });
    expect(res.statusCode).toBe(201);
    expect(res.json().repo).toMatchObject({
      name: 'fresh',
      description: 'A new project',
      bare: true,
      defaultBranch: 'main',
      lastCommit: null,
    });
    const dir = path.join(root.dir, 'fresh.git');
    expect((await readdir(dir)).sort()).toEqual([
      'HEAD',
      'config',
      'description',
      'objects',
      'refs',
    ]);
    expect(await readFile(path.join(dir, 'description'), 'utf8')).toBe('A new project\n');

    const list = await app.inject({ url: '/api/repos', headers: { authorization: AUTH } });
    expect(list.json().repos.map((r: { name: string }) => r.name)).toContain('fresh');
  });

  it('uses the default branch it is given', async () => {
    const res = await create({ name: 'trunk-repo', defaultBranch: 'trunk' });
    expect(res.json().repo.defaultBranch).toBe('trunk');
    const bad = await create({ name: 'bad-branch', defaultBranch: 'a..b' });
    expect(bad.statusCode).toBe(400);
    await expect(readdir(path.join(root.dir, 'bad-branch.git'))).rejects.toThrow(/ENOENT/);
  });

  it('refuses names that are taken, as a folder with or without .git', async () => {
    for (const name of ['demo', 'notes', 'fresh']) {
      const res = await create({ name });
      expect(res.statusCode, name).toBe(409);
      expect(res.json().error.code).toBe('conflict');
    }
  });

  it('gives a name to exactly one of two requests at once', async () => {
    const results = await Promise.all([create({ name: 'race' }), create({ name: 'race' })]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it('refuses unsafe and reserved names', async () => {
    for (const name of ['../escape', '.hidden', 'a/b', 'x.git', 'api', 'Assets', 'a b', '']) {
      const res = await create({ name });
      expect(res.statusCode, name).toBe(400);
    }
    await expect(readFile(path.join(root.dir, '..', 'escape.git', 'HEAD'))).rejects.toThrow();
  });

  it('refuses writes when writing is off, from other sites and not as JSON', async () => {
    expect((await create({ name: 'off' }, SAME_ORIGIN, readOnly)).statusCode).toBe(403);
    expect(
      (await create({ name: 'csrf' }, { authorization: AUTH, 'sec-fetch-site': 'cross-site' }))
        .statusCode,
    ).toBe(403);
    const form = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: { authorization: AUTH, 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'name=form',
    });
    expect(form.statusCode).toBe(415);
    expect((await create({ name: 'anon' }, {})).statusCode).toBe(401);
    await expect(readdir(root.dir)).resolves.not.toContain('csrf.git');
  });

  it('takes a push into the new repository', async () => {
    expect((await create({ name: 'pushed' })).statusCode).toBe(201);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as AddressInfo).port;
    const client = await tempDir('git-ui-client-');
    onTestFinished(() => client.cleanup());
    const work = path.join(client.dir, 'work');
    await git(client.dir, ['init', '--quiet', '--initial-branch=main', work]);
    await writeFile(path.join(work, 'a.txt'), 'a\n');
    await git(work, ['add', 'a.txt']);
    await git(work, [
      '-c',
      'user.name=A',
      '-c',
      'user.email=a@example.com',
      'commit',
      '-qm',
      'First',
    ]);
    await git(work, [
      'push',
      '--quiet',
      `http://admin:correct%20horse@127.0.0.1:${port}/pushed.git`,
      'main',
    ]);
    const repo = await app.inject({ url: '/api/repos/pushed', headers: { authorization: AUTH } });
    expect(repo.json().repo.lastCommit.subject).toBe('First');
  });
});
