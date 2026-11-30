import { Readable } from 'node:stream';
import type { RepoLocation } from './repos.js';
import { GitError, gitProcess } from './run.js';

/**
 * git's smart HTTP protocol: `upload-pack` answers fetches and clones,
 * `receive-pack` takes pushes. Both run with `--stateless-rpc`, one process
 * per HTTP request, under the same pinned config and empty environment as
 * every other git call (see run.ts).
 */
export type Service = 'upload-pack' | 'receive-pack';

/** `git-upload-pack` and `git-receive-pack`, as clients name them. */
export function parseService(value: unknown): Service | null {
  if (value === 'git-upload-pack') return 'upload-pack';
  if (value === 'git-receive-pack') return 'receive-pack';
  return null;
}

/**
 * Config for receive-pack on top of PINNED_CONFIG, which already turns hooks
 * off (`core.hooksPath=/dev/null`: no pre-receive, update, post-receive or
 * proc-receive). Settings a repository has that only refuse more, such as
 * `receive.denyNonFastForwards` or `receive.denyDeletes`, are left alone.
 */
export function receivePackConfig(maxInputBytes: number): [string, string][] {
  return [
    // Malformed objects, and .gitmodules or tree tricks aimed at whoever
    // clones next, are refused.
    ['receive.fsckObjects', 'true'],
    // `updateInstead` would check the pushed files out into the repository's
    // work tree, running the smudge filters its attributes name.
    ['receive.denyCurrentBranch', 'refuse'],
    ['receive.denyDeleteCurrent', 'refuse'],
    ['receive.maxInputSize', String(maxInputBytes)],
  ];
}

export interface ServiceOptions {
  /** Only list the refs (`GET info/refs`) instead of answering a request. */
  advertise: boolean;
  /** receive.maxInputSize: the largest pack a push may send. */
  maxInputBytes: number;
}

/** The git arguments for one request of `service`. */
export function serviceArgs(repo: RepoLocation, service: Service, options: ServiceOptions) {
  const config =
    service === 'receive-pack'
      ? receivePackConfig(options.maxInputBytes).flatMap(([key, value]) => [
          '-c',
          `${key}=${value}`,
        ])
      : [];
  return [
    ...config,
    service,
    '--stateless-rpc',
    ...(options.advertise ? ['--advertise-refs'] : []),
    // An absolute path from the registry, so never read as an option.
    repo.gitDir,
  ];
}

/** One pkt-line: four hex digits of length (including themselves), then the data. */
export function pktLine(data: string): Buffer {
  const body = Buffer.from(data, 'utf8');
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, '0')), body]);
}

export const FLUSH_PKT = Buffer.from('0000');

/**
 * The first lines of a `GET info/refs` answer in protocol v0 and v1. In
 * protocol v2 git's own http-backend leaves them out for upload-pack, and so
 * do we; receive-pack has no v2 and always gets them.
 */
export function advertisementHeader(service: Service, protocol: string | null): Buffer | null {
  if (service === 'upload-pack' && protocol?.split(':').includes('version=2')) return null;
  return Buffer.concat([pktLine(`# service=git-${service}\n`), FLUSH_PKT]);
}

/**
 * GIT_PROTOCOL from the client's `Git-Protocol` header (`version=2`), or
 * null. git only reads `key=value` pairs from it, but it is still a request
 * value going into git's environment, so anything else is dropped.
 */
export function gitProtocol(header: unknown): string | null {
  if (typeof header !== 'string' || header.length > 256) return null;
  return /^[A-Za-z0-9._-]+(=[A-Za-z0-9._-]*)?(:[A-Za-z0-9._-]+(=[A-Za-z0-9._-]*)?)*$/.test(header)
    ? header
    : null;
}

export interface RunningService {
  /**
   * `prefix`, then everything git writes. When git fails before writing
   * anything the stream errors, so the route can still answer with an
   * error. When git fails after that, the stream just ends: the client has
   * git's own report of what went wrong (a rejected ref, an unpack error).
   * Destroying the stream kills git, which cuts the client off mid-pack.
   */
  output: Readable;
  /** Resolves with git's exit code and the start of its stderr once it exits. */
  exited: Promise<{ code: number | null; stderr: string }>;
}

const MAX_STDERR = 4096;

/** Starts one `--stateless-rpc` request of `service`, reading `input` as its request body. */
export function runService(
  repo: RepoLocation,
  service: Service,
  options: ServiceOptions & {
    protocol: string | null;
    input?: Readable;
    prefix?: Buffer | null;
  },
): RunningService {
  const args = serviceArgs(repo, service, options);
  const child = gitProcess(repo, args, options.protocol ? { GIT_PROTOCOL: options.protocol } : {});

  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < MAX_STDERR) stderr += chunk.toString('utf8').slice(0, MAX_STDERR);
  });

  let started = false;
  const output = new Readable({
    read() {
      child.stdout.resume();
    },
    destroy(error, callback) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      callback(error);
    },
  });
  const start = () => {
    if (started) return;
    started = true;
    if (options.prefix) output.push(options.prefix);
  };
  child.stdout.on('data', (chunk: Buffer) => {
    start();
    if (!output.push(chunk)) child.stdout.pause();
  });

  const exited = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.once('error', (error) => {
      output.destroy(error);
      resolve({ code: null, stderr: error.message });
    });
    child.once('close', (code, signal) => {
      resolve({ code, stderr });
      if (output.destroyed) return;
      if (code === 0 || (started && signal === null)) {
        start();
        output.push(null);
        return;
      }
      output.destroy(
        new GitError(args, code, stderr || `git ${service} ${signal ? 'was stopped' : 'failed'}`),
      );
    });
  });

  // git may exit before it has read the whole request (a refused push).
  child.stdin.on('error', () => {});
  if (options.input) {
    options.input.once('error', (error) => output.destroy(error));
    options.input.pipe(child.stdin);
  } else {
    child.stdin.end();
  }

  return { output, exited };
}
