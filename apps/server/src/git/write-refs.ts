import { badRequest, HttpError, notFound } from '../lib/errors.js';
import type { RepoLocation } from './repos.js';
import { git, GitError } from './run.js';
import { defaultBranch } from './summary.js';
import { isFullSha, isSafeRef } from './validate.js';

/**
 * Creating and deleting branches and tags from the web. Every change is one
 * `update-ref` that names the value it expects to replace: nothing (the
 * empty string) when creating, the object the page showed when deleting. A
 * push in between makes git refuse, which is a 409, never a lost commit.
 */
export type RefType = 'branch' | 'tag';

const PREFIX: Record<RefType, string> = { branch: 'refs/heads/', tag: 'refs/tags/' };

/** Who writes: the committer of reflog entries and the tagger of annotated tags. */
export interface Identity {
  name: string;
  email: string;
}

function identityEnv(identity: Identity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

/**
 * Why `name` cannot be a new branch or tag, or null. On top of git's own
 * rules (`check-ref-format`) and the stricter `isSafeRef`: not `HEAD`, not
 * a full ref name, and not a full sha, which the lookup order in resolve.ts
 * would always read as a commit.
 */
export async function refNameProblem(
  repo: RepoLocation,
  type: RefType,
  name: string,
): Promise<string | null> {
  const invalid = `"${name}" is not a ${type} name git-ui accepts`;
  if (
    !isSafeRef(name) ||
    name === 'HEAD' ||
    name.startsWith('refs/') ||
    /^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(name)
  ) {
    return invalid;
  }
  try {
    await git(repo, ['check-ref-format', `${PREFIX[type]}${name}`]);
  } catch (err) {
    if (err instanceof GitError) return invalid;
    throw err;
  }
  return null;
}

const stale = (type: RefType, name: string) =>
  new HttpError(
    409,
    `The ${type} "${name}" changed in the meantime; reload and try again`,
    'stale',
  );

/** Turns git's refusals into answers; rethrows anything else. */
function refError(err: unknown, type: RefType, name: string): never {
  if (err instanceof GitError) {
    if (/already exists/.test(err.stderr)) {
      throw new HttpError(409, `A ${type} called "${name}" already exists`, 'conflict');
    }
    if (/exists; cannot create/.test(err.stderr)) {
      throw new HttpError(
        409,
        `"${name}" clashes with an existing ${type}: a name cannot also be a folder of names`,
        'conflict',
      );
    }
    if (/but expected|unable to resolve reference/.test(err.stderr)) throw stale(type, name);
  }
  throw err;
}

/**
 * Creates the branch or tag `name` at `commit` (a full sha). A tag with a
 * `message` is annotated, made by `git tag` with signing pinned off; the
 * rest is `update-ref` with an empty old value, so an existing ref is never
 * moved.
 */
export async function createRef(
  repo: RepoLocation,
  type: RefType,
  name: string,
  commit: string,
  { message, identity }: { message: string | null; identity: Identity },
): Promise<void> {
  if (!isFullSha(commit)) throw new Error(`Expected a full commit sha, got "${commit}"`);
  const problem = await refNameProblem(repo, type, name);
  if (problem) throw badRequest(problem);

  const env = identityEnv(identity);
  try {
    if (type === 'tag' && message !== null) {
      await git(
        repo,
        [
          // gpg.program is pinned to `false` already; these keep git from trying.
          '-c',
          'tag.gpgSign=false',
          '-c',
          'tag.forceSignAnnotated=false',
          'tag',
          '--annotate',
          '--cleanup=whitespace',
          '-m',
          message,
          '--end-of-options',
          name,
          commit,
        ],
        { env },
      );
    } else {
      await git(
        repo,
        ['update-ref', '-m', `git-ui: create ${type}`, `${PREFIX[type]}${name}`, commit, ''],
        { env },
      );
    }
  } catch (err) {
    refError(err, type, name);
  }
}

/**
 * Deletes the branch or tag `name` if it still points to `expected`, the
 * commit the page showed (a tag's peeled commit). Never the default branch
 * or a branch checked out in a work tree: deleting it under a clone, like
 * pushing to it, is refused. Returns the object the ref pointed to.
 */
export async function deleteRef(
  repo: RepoLocation,
  type: RefType,
  name: string,
  expected: string,
  identity: Identity,
): Promise<string> {
  if (!isSafeRef(name) || name.startsWith('refs/')) throw badRequest(`Invalid ${type} name`);
  if (!isFullSha(expected)) throw badRequest('`sha` must be a full commit sha');
  const ref = `${PREFIX[type]}${name}`;

  // for-each-ref also lists refs below `ref` (refs/heads/a matches a/b), so
  // keep only the exact name.
  const out = await git(repo, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(worktreepath)',
    ref,
  ]);
  const line = out
    .split('\n')
    .map((l) => l.split('\0'))
    .find(([refname]) => refname === ref);
  if (!line) throw notFound(type === 'branch' ? 'Branch' : 'Tag');
  const [, object = '', peeled = '', worktree = ''] = line;

  if ((peeled || object) !== expected) throw stale(type, name);
  if (type === 'branch') {
    if (name === (await defaultBranch(repo))) {
      throw new HttpError(409, 'The default branch cannot be deleted', 'protected');
    }
    if (worktree) {
      throw new HttpError(409, `"${name}" is checked out in a work tree`, 'protected');
    }
  }

  try {
    await git(repo, ['update-ref', '-m', `git-ui: delete ${type}`, '-d', ref, object], {
      env: identityEnv(identity),
    });
  } catch (err) {
    refError(err, type, name);
  }
  return object;
}
