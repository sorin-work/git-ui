import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listBranches, listTags } from '../git/refs.js';
import type { RepoRegistry } from '../git/repos.js';
import { resolveCommit } from '../git/resolve.js';
import { defaultBranch } from '../git/summary.js';
import { createRef, deleteRef, type Identity, type RefType } from '../git/write-refs.js';
import { findRepo } from './repos.js';

const newBranchBody = z.object({
  name: z.string().min(1).max(255),
  /** Branch, tag or commit to start from; the default branch without one. */
  from: z.string().min(1).max(255).optional(),
});

const newTagBody = z.object({
  name: z.string().min(1).max(255),
  target: z.string().min(1).max(255).optional(),
  /** With a message the tag is annotated, otherwise lightweight. */
  message: z.string().max(10_000).optional(),
});

const deleteQuery = z.object({
  name: z.string().min(1).max(255),
  /** The commit the page showed; anything else is a 409. */
  sha: z.string().min(1).max(64),
});

export async function refRoutes(
  app: FastifyInstance,
  { registry, identity }: { registry: RepoRegistry; identity: Identity },
) {
  app.get('/repos/:repo/branches', async (request) => {
    const repo = await findRepo(registry, request.params);
    const main = await defaultBranch(repo);
    return { defaultBranch: main, branches: await listBranches(repo, main) };
  });

  app.get('/repos/:repo/tags', async (request) => {
    const repo = await findRepo(registry, request.params);
    return { tags: await listTags(repo) };
  });

  // Writes: only with WRITE_ACCESS, as JSON from git-ui's own pages (app.ts).

  app.post('/repos/:repo/branches', async (request, reply) => {
    const repo = await findRepo(registry, request.params);
    const body = newBranchBody.parse(request.body);
    const { commit } = await resolveCommit(repo, body.from);
    await createRef(repo, 'branch', body.name, commit, { message: null, identity });
    request.log.info(
      { repo: repo.name, ref: `refs/heads/${body.name}`, new: commit },
      'ref created',
    );
    return reply.status(201).send({ branch: { name: body.name, sha: commit } });
  });

  app.post('/repos/:repo/tags', async (request, reply) => {
    const repo = await findRepo(registry, request.params);
    const body = newTagBody.parse(request.body);
    const { commit } = await resolveCommit(repo, body.target);
    const message = body.message?.trim() ? body.message : null;
    await createRef(repo, 'tag', body.name, commit, { message, identity });
    request.log.info(
      { repo: repo.name, ref: `refs/tags/${body.name}`, new: commit },
      'ref created',
    );
    return reply
      .status(201)
      .send({ tag: { name: body.name, sha: commit, annotated: message !== null } });
  });

  for (const [type, path] of [
    ['branch', 'branches'],
    ['tag', 'tags'],
  ] as [RefType, string][]) {
    app.delete(`/repos/:repo/${path}`, async (request, reply) => {
      const repo = await findRepo(registry, request.params);
      const { name, sha } = deleteQuery.parse(request.query);
      const old = await deleteRef(repo, type, name, sha, identity);
      const ref = `${type === 'branch' ? 'refs/heads' : 'refs/tags'}/${name}`;
      request.log.info({ repo: repo.name, ref, old }, 'ref deleted');
      return reply.status(204).send();
    });
  }
}
