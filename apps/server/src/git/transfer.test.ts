import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestRepo, tempDir } from '../../test/repo.js';
import type { RepoLocation } from './repos.js';
import { GitError } from './run.js';
import {
  advertisementHeader,
  gitProtocol,
  parseService,
  pktLine,
  runService,
  serviceArgs,
} from './transfer.js';

describe('pkt-lines and headers', () => {
  it('prefixes data with its length in hex, counting the prefix', () => {
    expect(pktLine('# service=git-upload-pack\n').toString()).toBe(
      '001e# service=git-upload-pack\n',
    );
    expect(pktLine('').toString()).toBe('0004');
  });

  it('leaves the service header out only for upload-pack in protocol v2', () => {
    expect(advertisementHeader('upload-pack', null)?.toString()).toBe(
      '001e# service=git-upload-pack\n0000',
    );
    expect(advertisementHeader('upload-pack', 'version=2')).toBeNull();
    expect(advertisementHeader('upload-pack', 'object-format=sha1:version=2')).toBeNull();
    expect(advertisementHeader('receive-pack', 'version=2')?.toString()).toContain(
      '# service=git-receive-pack',
    );
  });

  it('passes on only plain key=value pairs from Git-Protocol', () => {
    expect(gitProtocol('version=2')).toBe('version=2');
    expect(gitProtocol('version=2:object-format=sha256')).toBe('version=2:object-format=sha256');
    expect(gitProtocol(undefined)).toBeNull();
    expect(gitProtocol('version=2\nX=1')).toBeNull();
    expect(gitProtocol('version=2 $(id)')).toBeNull();
    expect(gitProtocol('x'.repeat(300))).toBeNull();
  });

  it('knows the two services and nothing else', () => {
    expect(parseService('git-upload-pack')).toBe('upload-pack');
    expect(parseService('git-receive-pack')).toBe('receive-pack');
    expect(parseService('git-upload-archive')).toBeNull();
    expect(parseService(['git-upload-pack'])).toBeNull();
  });

  it('pins receive-pack settings and ends with the git directory', () => {
    const repo = { name: 'r', path: '/srv/r', gitDir: '/srv/r/.git', bare: false };
    const push = serviceArgs(repo, 'receive-pack', { advertise: false, maxInputBytes: 10 });
    expect(push).toEqual([
      '-c',
      'receive.fsckObjects=true',
      '-c',
      'receive.denyCurrentBranch=refuse',
      '-c',
      'receive.denyDeleteCurrent=refuse',
      '-c',
      'receive.maxInputSize=10',
      'receive-pack',
      '--stateless-rpc',
      '/srv/r/.git',
    ]);
    expect(serviceArgs(repo, 'upload-pack', { advertise: true, maxInputBytes: 10 })).toEqual([
      'upload-pack',
      '--stateless-rpc',
      '--advertise-refs',
      '/srv/r/.git',
    ]);
  });
});

describe('runService', () => {
  let root: Awaited<ReturnType<typeof tempDir>>;
  let repo: RepoLocation;

  beforeAll(async () => {
    root = await tempDir();
    const test = await TestRepo.create(root.dir, 'r');
    await test.commit('One', { 'a.txt': 'a\n' });
    repo = { name: 'r', path: test.path, gitDir: `${test.path}/.git`, bare: false };
  });

  afterAll(() => root.cleanup());

  const options = { advertise: true, maxInputBytes: 1024, protocol: null };

  it('streams the prefix, then what git writes', async () => {
    const { output, exited } = runService(repo, 'upload-pack', {
      ...options,
      prefix: Buffer.from('PREFIX'),
    });
    const body = await text(output);
    expect(body.startsWith('PREFIX')).toBe(true);
    expect(body).toContain('refs/heads/main');
    expect((await exited).code).toBe(0);
  });

  it('errors when git fails before writing anything', async () => {
    const missing = { ...repo, gitDir: `${root.dir}/missing` };
    const { output } = runService(missing, 'upload-pack', { ...options, prefix: null });
    await expect(text(output)).rejects.toBeInstanceOf(GitError);
  });

  it('kills git when the output is destroyed', async () => {
    // A request that never ends: git waits for more input until it is killed.
    const input = new Readable({ read() {} });
    const { output, exited } = runService(repo, 'upload-pack', {
      ...options,
      advertise: false,
      input,
    });
    output.on('error', () => {});
    output.destroy();
    expect((await exited).code).toBeNull();
  });
});
