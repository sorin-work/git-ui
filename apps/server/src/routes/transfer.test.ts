import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testApp } from '../../test/app.js';
import { loadConfig } from '../config.js';
import { TestRepo, tempDir } from '../../test/repo.js';
import { git, GitError } from '../git/run.js';
import { FLUSH_PKT, pktLine } from '../git/transfer.js';

const LOGIN = { AUTH_USERNAME: 'admin', AUTH_PASSWORD: 'correct horse' };
const AUTH = `Basic ${Buffer.from('admin:correct horse').toString('base64')}`;
const IDENTITY = ['-c', 'user.name=Pusher', '-c', 'user.email=pusher@example.com'];

async function listen(app: FastifyInstance) {
  await app.listen({ port: 0, host: '127.0.0.1' });
  return (app.server.address() as AddressInfo).port;
}

/** The message of a failing git command, or null when it worked. */
async function failure(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    if (err instanceof GitError) return err.stderr;
    throw err;
  }
}

describe('cloning and pushing over HTTP', () => {
  let root: Awaited<ReturnType<typeof tempDir>>;
  let work: Awaited<ReturnType<typeof tempDir>>;
  let readOnly: FastifyInstance;
  let writable: FastifyInstance;
  let readUrl: string;
  let writeUrl: string;
  let demo: TestRepo;
  const marker = () => path.join(work.dir, 'hook-ran');

  beforeAll(async () => {
    root = await tempDir();
    work = await tempDir('git-ui-client-');
    demo = await TestRepo.create(root.dir, 'demo');
    await demo.commit('Initial commit', { 'README.md': '# Demo\n' });
    await demo.commit('Second', { 'src/a.ts': 'export const a = 1;\n' });
    // Would check pushed files out into the clone (running its filters).
    await demo.run(['config', 'receive.denyCurrentBranch', 'updateInstead']);
    await git(root.dir, ['clone', '--quiet', '--bare', demo.path, 'shared.git']);
    await git(root.dir, ['init', '--quiet', '--bare', '--initial-branch=main', 'empty.git']);
    await git(root.dir, ['clone', '--quiet', '--bare', demo.path, 'strict.git']);
    await git(path.join(root.dir, 'strict.git'), ['config', 'receive.denyNonFastForwards', 'true']);

    // Hooks that must never run: in the hooks folder and through core.hooksPath.
    const shared = path.join(root.dir, 'shared.git');
    const hook = `#!/bin/sh\ntouch '${marker()}'\n`;
    await mkdir(path.join(shared, 'hooks'), { recursive: true });
    await mkdir(path.join(shared, 'other-hooks'), { recursive: true });
    for (const name of ['pre-receive', 'update', 'post-receive', 'post-update']) {
      for (const dir of ['hooks', 'other-hooks']) {
        await writeFile(path.join(shared, dir, name), hook);
        await chmod(path.join(shared, dir, name), 0o755);
      }
    }
    await git(shared, ['config', 'core.hooksPath', path.join(shared, 'other-hooks')]);

    readOnly = await testApp(root.dir, LOGIN);
    writable = await testApp(root.dir, { ...LOGIN, WRITE_ACCESS: 'true' });
    readUrl = `http://admin:correct%20horse@127.0.0.1:${await listen(readOnly)}`;
    writeUrl = `http://admin:correct%20horse@127.0.0.1:${await listen(writable)}`;
  });

  afterAll(async () => {
    await readOnly.close();
    await writable.close();
    await root.cleanup();
    await work.cleanup();
  });

  /** Clones `repo` from `base` into a fresh folder and returns its path. */
  async function clone(base: string, repo: string, extra: string[] = []) {
    const dest = path.join(work.dir, `${repo}-${Math.random().toString(36).slice(2)}`);
    await git(work.dir, ['clone', '--quiet', ...extra, `${base}/${repo}.git`, dest]);
    return dest;
  }

  async function commitIn(dir: string, file: string, content: string) {
    await writeFile(path.join(dir, file), content);
    await git(dir, ['add', file]);
    await git(dir, [...IDENTITY, 'commit', '--quiet', '-m', `Change ${file}`]);
    return (await git(dir, ['rev-parse', 'HEAD'])).trim();
  }

  it('clones a repository with its history', async () => {
    const dir = await clone(readUrl, 'demo');
    expect(await readFile(path.join(dir, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect((await git(dir, ['rev-parse', 'HEAD'])).trim()).toBe(
      (await demo.run(['rev-parse', 'HEAD'])).trim(),
    );
  });

  it('clones with protocol v0 as well as v2', async () => {
    const dir = await clone(readUrl, 'demo', ['-c', 'protocol.version=0']);
    expect((await git(dir, ['log', '--format=%s'])).trim().split('\n')).toEqual([
      'Second',
      'Initial commit',
    ]);
  });

  it('refuses a wrong password and an unknown repository', async () => {
    const wrong = readUrl.replace('correct%20horse', 'wrong-password');
    expect(await failure(clone(wrong, 'demo'))).toMatch(/Authentication failed|401/);
    expect(await failure(clone(readUrl, 'nope'))).toMatch(/not found|404/);
  });

  it('refuses pushes when writing is off', async () => {
    const dir = await clone(readUrl, 'shared');
    await commitIn(dir, 'new.txt', 'new\n');
    expect(await failure(git(dir, ['push', '--quiet', 'origin', 'main']))).toMatch(/403/);
  });

  it('takes a push and shows it through the API', async () => {
    const dir = await clone(writeUrl, 'shared');
    const sha = await commitIn(dir, 'pushed.txt', 'pushed\n');
    await git(dir, ['push', '--quiet', 'origin', 'main', 'main:refs/heads/topic']);

    const res = await writable.inject({
      url: '/api/repos/shared/branches',
      headers: { authorization: AUTH },
    });
    const branches = res.json().branches as { name: string; sha: string }[];
    expect(branches.find((b) => b.name === 'main')?.sha).toBe(sha);
    expect(branches.find((b) => b.name === 'topic')?.sha).toBe(sha);
  });

  it('never runs the repository’s hooks', async () => {
    const dir = await clone(writeUrl, 'shared');
    await commitIn(dir, 'hooked.txt', 'x\n');
    await git(dir, ['push', '--quiet', 'origin', 'main']);
    await expect(readFile(marker())).rejects.toThrow(/ENOENT/);
  });

  it('pushes into an empty repository', async () => {
    const dir = path.join(work.dir, 'fresh');
    await git(work.dir, ['init', '--quiet', '--initial-branch=main', dir]);
    const sha = await commitIn(dir, 'first.txt', 'first\n');
    await git(dir, ['push', '--quiet', `${writeUrl}/empty.git`, 'main']);
    expect((await git(path.join(root.dir, 'empty.git'), ['rev-parse', 'main'])).trim()).toBe(sha);
  });

  it('refuses the checked-out branch of a clone, but not other branches', async () => {
    const dir = await clone(writeUrl, 'demo');
    await commitIn(dir, 'b.txt', 'b\n');
    expect(await failure(git(dir, ['push', '--quiet', 'origin', 'main']))).toMatch(
      /currently checked out/,
    );
    await git(dir, ['push', '--quiet', 'origin', 'main:feature']);
    expect((await demo.run(['rev-parse', 'feature'])).trim()).toBe(
      (await git(dir, ['rev-parse', 'HEAD'])).trim(),
    );
    // The clone's own files were not touched.
    await expect(readFile(path.join(demo.path, 'b.txt'))).rejects.toThrow(/ENOENT/);
  });

  it('keeps a repository’s own receive.denyNonFastForwards', async () => {
    const dir = await clone(writeUrl, 'strict');
    await git(dir, ['reset', '--quiet', '--hard', 'HEAD~1']);
    await commitIn(dir, 'other.txt', 'other\n');
    expect(await failure(git(dir, ['push', '--quiet', '--force', 'origin', 'main']))).toMatch(
      /non-fast-forward|rejected/,
    );
  });

  it('refuses malformed objects', async () => {
    const dir = await clone(writeUrl, 'shared');
    const tree = (await git(dir, ['rev-parse', 'HEAD^{tree}'])).trim();
    const bad = `tree ${tree}\nauthor nobody\ncommitter nobody\n\nbroken\n`;
    await writeFile(path.join(dir, 'bad-commit'), bad);
    const sha = (
      await git(dir, ['hash-object', '-w', '-t', 'commit', '--literally', 'bad-commit'])
    ).trim();
    await git(dir, ['update-ref', 'refs/heads/bad', sha]);
    expect(await failure(git(dir, ['push', '--quiet', 'origin', 'bad']))).toMatch(
      /fsck|unpack|rejected/i,
    );
    expect(
      await failure(git(path.join(root.dir, 'shared.git'), ['rev-parse', '--verify', 'bad'])),
    ).not.toBeNull();
  });

  describe('requests', () => {
    const lsRefs = Buffer.concat([
      pktLine('command=ls-refs\n'),
      Buffer.from('0001'),
      pktLine('ref-prefix refs/heads/\n'),
      FLUSH_PKT,
    ]);
    const v2 = {
      authorization: AUTH,
      'git-protocol': 'version=2',
      'content-type': 'application/x-git-upload-pack-request',
    };

    it('answers info/refs with the service header in v0 and without it in v2', async () => {
      const v0 = await readOnly.inject({
        url: '/demo.git/info/refs?service=git-upload-pack',
        headers: { authorization: AUTH },
      });
      expect(v0.statusCode).toBe(200);
      expect(v0.headers['content-type']).toBe('application/x-git-upload-pack-advertisement');
      expect(v0.headers['cache-control']).toBe('no-cache, max-age=0, must-revalidate');
      expect(v0.body.startsWith('001e# service=git-upload-pack\n0000')).toBe(true);

      const two = await readOnly.inject({
        url: '/demo.git/info/refs?service=git-upload-pack',
        headers: { authorization: AUTH, 'git-protocol': 'version=2' },
      });
      expect(two.body.startsWith('000eversion 2\n')).toBe(true);
    });

    it('reads gzipped requests', async () => {
      const plain = await readOnly.inject({
        method: 'POST',
        url: '/demo.git/git-upload-pack',
        headers: v2,
        payload: lsRefs,
      });
      const zipped = await readOnly.inject({
        method: 'POST',
        url: '/demo.git/git-upload-pack',
        headers: { ...v2, 'content-encoding': 'gzip' },
        payload: gzipSync(lsRefs),
      });
      expect(plain.statusCode).toBe(200);
      expect(plain.headers['content-type']).toBe('application/x-git-upload-pack-result');
      expect(plain.body).toContain('refs/heads/main');
      expect(zipped.body).toBe(plain.body);
    });

    it('accepts only git’s own request types, so other sites cannot post a push', async () => {
      const res = await writable.inject({
        method: 'POST',
        url: '/shared.git/git-receive-pack',
        headers: { authorization: AUTH, 'content-type': 'text/plain' },
        payload: '0000',
      });
      expect(res.statusCode).toBe(415);
      const other = await writable.inject({
        method: 'POST',
        url: '/shared.git/git-receive-pack',
        headers: { authorization: AUTH, 'content-type': 'application/x-git-upload-pack-request' },
        payload: '0000',
      });
      expect(other.statusCode).toBe(415);
      const brotli = await readOnly.inject({
        method: 'POST',
        url: '/demo.git/git-upload-pack',
        headers: { ...v2, 'content-encoding': 'br' },
        payload: lsRefs,
      });
      expect(brotli.statusCode).toBe(415);
    });

    it('needs the login, the .git suffix and a smart client', async () => {
      const anonymous = await readOnly.inject('/demo.git/info/refs?service=git-upload-pack');
      expect(anonymous.statusCode).toBe(401);
      const headers = { authorization: AUTH };
      expect(
        (await readOnly.inject({ url: '/demo/info/refs?service=git-upload-pack', headers }))
          .statusCode,
      ).toBe(404);
      expect((await readOnly.inject({ url: '/demo.git/info/refs', headers })).statusCode).toBe(403);
      expect(
        (await readOnly.inject({ url: '/demo.git/info/refs?service=git-receive-pack', headers }))
          .statusCode,
      ).toBe(403);
      expect(
        (await writable.inject({ url: '/demo.git/info/refs?service=git-receive-pack', headers }))
          .statusCode,
      ).toBe(200);
    });
  });
});

describe('WRITE_ACCESS', () => {
  it('needs a login', () => {
    expect(() => loadConfig({ WRITE_ACCESS: 'true' })).toThrow(/needs a login/);
    expect(loadConfig({ WRITE_ACCESS: 'true', ...LOGIN }).writeAccess).toBe(true);
    expect(loadConfig({}).writeAccess).toBe(false);
  });
});
