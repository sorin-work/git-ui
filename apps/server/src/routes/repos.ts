import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createRepository } from '../git/create.js';
import type { RepoLocation, RepoRegistry } from '../git/repos.js';
import { refCounts, summarize } from '../git/summary.js';
import { notFound } from '../lib/errors.js';

export const repoParams = z.object({ repo: z.string() });

const newRepoBody = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  defaultBranch: z.string().min(1).max(255).default('main'),
});

/** Resolves the `:repo` URL parameter or throws a 404. */
export async function findRepo(registry: RepoRegistry, params: unknown): Promise<RepoLocation> {
  const { repo } = repoParams.parse(params);
  const location = await registry.get(repo);
  if (!location) throw notFound('Repository');
  return location;
}

export async function repoRoutes(app: FastifyInstance, { registry }: { registry: RepoRegistry }) {
  app.get('/repos', async () => {
    const repos = await registry.list();
    return { repos: await Promise.all(repos.map(summarize)) };
  });

  /** A new, empty bare repository `<name>.git` (only with WRITE_ACCESS, see app.ts). */
  app.post('/repos', async (request, reply) => {
    const body = newRepoBody.parse(request.body);
    // One line of plain text, as gitweb and cgit show it.
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    const description = body.description?.replace(/[\0-\x1f\x7f]+/g, ' ').trim() || null;
    await createRepository(registry.reposDir, {
      name: body.name,
      description,
      defaultBranch: body.defaultBranch,
    });
    const repo = await registry.get(body.name);
    if (!repo) throw new Error(`New repository ${body.name} is not in the registry`);
    request.log.info({ repo: repo.name }, 'repository created');
    return reply.status(201).send({ repo: await summarize(repo) });
  });

  app.get('/repos/:repo', async (request) => {
    const repo = await findRepo(registry, request.params);
    const [summary, counts] = await Promise.all([summarize(repo), refCounts(repo)]);
    return { repo: { ...summary, ...counts } };
  });
}
