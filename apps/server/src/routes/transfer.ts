import { pipeline } from 'node:stream';
import type { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { RepoLocation, RepoRegistry } from '../git/repos.js';
import { GitError } from '../git/run.js';
import {
  advertisementHeader,
  gitProtocol,
  parseService,
  runService,
  type Service,
} from '../git/transfer.js';
import { markTimedOut } from '../lib/error-handler.js';
import { HttpError, notFound } from '../lib/errors.js';
import { requestContext } from '../lib/request-context.js';
import { Semaphore } from '../lib/semaphore.js';

const SERVICES: Service[] = ['upload-pack', 'receive-pack'];

const params = z.object({ repo: z.string() });

export interface TransferLimits {
  maxConcurrent: number;
  timeoutMs: number;
  queueTimeoutMs: number;
  pushMaxBytes: number;
}

/**
 * git's smart HTTP protocol at `/<name>.git/...`, outside `/api`, so the
 * clone URL is the repository's name. Fetching only reads; pushing needs
 * WRITE_ACCESS (which config only allows together with a login).
 */
export async function transferRoutes(
  app: FastifyInstance,
  {
    registry,
    writeAccess,
    limits,
  }: { registry: RepoRegistry; writeAccess: boolean; limits: TransferLimits },
) {
  // Transfers stream for as long as they take, like downloads, so they get
  // their own limit instead of holding git slots.
  const slots = new Semaphore(limits.maxConcurrent, limits.queueTimeoutMs);

  // The request body goes to git as a stream, unread. Only git's own request
  // types get here; the routes still check the exact type, because Fastify
  // also parses text/plain, which a page on another site can send.
  app.addContentTypeParser(
    SERVICES.map((service) => `application/x-git-${service}-request`),
    (_request, payload, done) => done(null, payload),
  );

  async function findGitRepo(request: FastifyRequest): Promise<RepoLocation> {
    const { repo } = params.parse(request.params);
    const name = repo.endsWith('.git') ? repo.slice(0, -'.git'.length) : null;
    const location = name ? await registry.get(name) : null;
    if (!location) throw notFound('Repository');
    return location;
  }

  function checkAllowed(service: Service) {
    if (service === 'receive-pack' && !writeAccess) {
      throw new HttpError(403, 'Pushing is turned off on this server (WRITE_ACCESS)', 'forbidden');
    }
  }

  async function serve(
    request: FastifyRequest,
    reply: FastifyReply,
    repo: RepoLocation,
    service: Service,
    options: { advertise: boolean; input?: () => Readable },
  ) {
    const protocol = gitProtocol(request.headers['git-protocol']);
    const release = await slots.acquire(requestContext.getStore()?.signal);
    let running;
    try {
      running = runService(repo, service, {
        advertise: options.advertise,
        maxInputBytes: limits.pushMaxBytes,
        protocol,
        // Made only now: a gunzip stream that failed while the request
        // waited for a slot would have had nobody listening.
        input: options.input?.(),
        prefix: options.advertise ? advertisementHeader(service, protocol) : null,
      });
    } catch (err) {
      release();
      throw err;
    }
    const { output, exited } = running;

    // Stop git when the transfer takes too long or the client goes away.
    const timer = setTimeout(() => {
      request.log.warn({ repo: repo.name, service }, 'transfer timed out');
      markTimedOut(request);
      output.destroy(new GitError([service], null, `${service} timed out`, { timedOut: true }));
    }, limits.timeoutMs);
    output.once('close', () => {
      clearTimeout(timer);
      release();
    });
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) output.destroy();
    });
    void exited.then(({ code, stderr }) => {
      if (code === null) {
        // Killed: the client left or the time limit passed (logged above).
        request.log.info({ repo: repo.name, service }, 'transfer stopped');
      } else if (code !== 0) {
        request.log.warn({ repo: repo.name, service, code, stderr }, 'git transfer failed');
      } else if (service === 'receive-pack' && !options.advertise) {
        request.log.info({ repo: repo.name }, 'push received');
      }
    });

    reply.header(
      'Content-Type',
      `application/x-git-${service}-${options.advertise ? 'advertisement' : 'result'}`,
    );
    reply.header('Cache-Control', 'no-cache, max-age=0, must-revalidate');
    return reply.send(output);
  }

  /** The refs, and what the server can do: the first request of every fetch and push. */
  app.get('/:repo/info/refs', async (request, reply) => {
    const repo = await findGitRepo(request);
    const service = parseService((request.query as Record<string, unknown>).service);
    if (!service) {
      throw new HttpError(
        403,
        "Only git's smart HTTP protocol is served; use git 1.6.6 or newer",
        'forbidden',
      );
    }
    checkAllowed(service);
    return serve(request, reply, repo, service, { advertise: true });
  });

  for (const service of SERVICES) {
    app.post(`/:repo/git-${service}`, async (request, reply) => {
      const repo = await findGitRepo(request);
      checkAllowed(service);
      if (request.headers['content-type'] !== `application/x-git-${service}-request`) {
        throw new HttpError(
          415,
          `Expected Content-Type application/x-git-${service}-request`,
          'unsupported_media_type',
        );
      }
      const body = request.body as Readable;
      const encoding = request.headers['content-encoding'];
      const gzip = encoding === 'gzip' || encoding === 'x-gzip';
      if (!gzip && encoding !== undefined && encoding !== 'identity') {
        throw new HttpError(
          415,
          `Unsupported Content-Encoding ${encoding}`,
          'unsupported_media_type',
        );
      }
      // git compresses large fetch requests (all the commits it already has).
      // pipeline() destroys the gunzip stream with any error, which stops git.
      const input = () => (gzip ? pipeline(body, createGunzip(), () => {}) : body);
      return serve(request, reply, repo, service, { advertise: false, input });
    });
  }
}
