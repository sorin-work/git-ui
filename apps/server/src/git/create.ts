import { lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { badRequest, HttpError } from '../lib/errors.js';
import { git } from './run.js';
import { isSafeRef, isSafeRepoName } from './validate.js';

/**
 * Names the web app's own paths use: a repository called `api` or `assets`
 * would have its pages answered by nginx's locations for those instead.
 */
export const RESERVED_NAMES = new Set([
  'api',
  'assets',
  'index.html',
  '50x.html',
  'favicon.svg',
  'theme.js',
]);

export interface NewRepository {
  name: string;
  description: string | null;
  defaultBranch: string;
}

/** Why `name` cannot be a new repository's URL name, or null. */
export function repoNameProblem(name: string): string | null {
  if (!isSafeRepoName(name)) {
    return 'Use letters, digits, ".", "_" and "-" (up to 100), not starting with "."';
  }
  if (/\.git$/i.test(name)) return 'Leave out ".git"; it is added to the folder name';
  if (RESERVED_NAMES.has(name.toLowerCase())) return `"${name}" is used by git-ui itself`;
  return null;
}

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

const taken = (name: string) =>
  new HttpError(409, `A repository called "${name}" already exists`, 'conflict');

/**
 * Creates an empty bare repository `<reposDir>/<name>.git` and returns its
 * folder. `--template=` (empty) copies nothing from the host's templates,
 * not even sample hooks. The folder is made without `recursive` first, so
 * of two requests for the same name exactly one gets it; if git then fails
 * the folder is removed again.
 */
export async function createRepository(reposDir: string, repo: NewRepository): Promise<string> {
  const problem = repoNameProblem(repo.name);
  if (problem) throw badRequest(problem);
  const branch = repo.defaultBranch;
  if (!isSafeRef(branch) || branch === 'HEAD' || branch.startsWith('refs/')) {
    throw badRequest(`"${branch}" is not a branch name git-ui accepts`);
  }

  const base = await realpath(reposDir);
  // The URL name `x` is the folder `x` or `x.git`; either one takes it.
  for (const folder of [repo.name, `${repo.name}.git`]) {
    if (await exists(path.join(base, folder))) throw taken(repo.name);
  }
  const dir = path.join(base, `${repo.name}.git`);
  try {
    await mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw taken(repo.name);
    throw err;
  }

  try {
    await git(dir, ['init', '--quiet', '--bare', '--template=', `--initial-branch=${branch}`]);
    if (repo.description) await writeFile(path.join(dir, 'description'), `${repo.description}\n`);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  return dir;
}
