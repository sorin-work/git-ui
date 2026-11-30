# Troubleshooting

## A repository is missing from the list

git-ui only looks at the **direct** subdirectories of `REPOS_DIR` (in docker:
the folder mounted at `/repos`, `REPOS_PATH` in `.env`). A directory is
skipped when:

- it is not a repository: it needs a `.git` folder or file, or the bare layout
  (`HEAD`, `objects/`, `refs/`)
- its name starts with a dot, or uses characters other than letters, digits,
  `.`, `_` and `-`
- it is a symlink that points outside `REPOS_DIR`; move or clone the
  repository into the folder instead
- its git data is outside `REPOS_DIR`: a `.git` file pointing elsewhere (a
  worktree or submodule of a repository that is not served), a `commondir`
  or `objects/info/alternates` entry outside the folder, or `objects` or
  `refs` linked out of it. The server log says `repository left out` with the
  reason. Move the main repository into `REPOS_DIR` too, or run
  `git repack -a -d` and delete `objects/info/alternates` to stop borrowing
  objects
- another directory has the same name once `.git` is dropped (`notes` and
  `notes.git`); only one of them is shown

In docker, check what the container actually sees:

```bash
docker compose exec server ls -la /repos
```

## The demo repositories were not created

With `SEED_DEMO=true` (the docker default) the server creates three sample
repositories, but only when the folder has no repositories at all. If the
folder is not writable by the server, it logs
`could not create the demo repositories` and starts with an empty list.

Without `REPOS_PATH` this works out of the box: the demo data goes into a
docker volume. With `REPOS_PATH`, the folder has to be writable by the
server image's `node` user (uid 1000). A folder docker created for the mount
usually belongs to root:

```bash
sudo chown 1000 /path/to/repos
```

To start over with fresh demo data, remove the volume:
`docker compose down -v`.

## "git took too long to answer" (504)

git commands are stopped after 15 seconds, and downloads after
`ARCHIVE_TIMEOUT_MS` (ten minutes by default). On very large repositories
this can happen for blame of a long file with deep history, a search across
the whole tree, or a compare between distant refs. Compare closer refs, open
the file's history instead of its blame, or pass `path` to the search API to
search a single folder.

## "The server is busy" (503)

git-ui runs at most `GIT_MAX_PROCESSES` git processes at once (twice the
number of CPUs by default) and at most `ARCHIVE_MAX_CONCURRENT` downloads
(2). A request that waits longer than `GIT_QUEUE_TIMEOUT_MS` (10 seconds)
for a free git process or download slot gets a 503 with `Retry-After`. On a big machine, or when many people use it, raise the
limits; on a small one, a few heavy pages at once (the repository list of
hundreds of repositories, branches without git 2.41) are the usual cause.

## "The result is too large to display" (413)

git printed more than 32 MB for one request, typically a commit or
comparison that touches huge generated files. Individual files are still
available from the **Raw** button.

## A file says "This file is too large to display"

Files over 1 MB are not sent to the browser. Use **Raw** to open or save
them.

## A file has no syntax highlighting

Highlighting is skipped for unknown file types and for files over 200,000
characters or with a line longer than 3,000 characters (minified bundles),
since highlighting those would freeze the page.

## HTML files open as plain text

That is deliberate. Only raster images and SVG are served with their real
content type, and every raw file gets a sandboxing `Content-Security-Policy`,
so a file committed to a repository can never run script with access to
git-ui.

## A download fails with "unsafe_tree" (422)

The commit's tree has entries that would write outside the archive's folder
when unpacked, such as a `..` path or a symlink to `/etc`. git does not
create such trees, but they can be built by hand, and git-ui refuses to
archive them. The files can still be browsed.

## Downloads include files marked export-ignore

git-ui builds zip and tar.gz downloads itself instead of running
`git archive`, because `git archive` runs programs the repository's config
chooses (filters and compressors). The price is that `export-ignore` and
`export-subst` in `.gitattributes` are not applied. Files tracked with Git LFS
are archived as their pointer files.

## My git config is ignored

That is deliberate. git-ui runs git without your `HOME`, the system config or
any `GIT_*` variables, and overrides the repository settings that could start
a program or change git's output. Aliases, colors, `log.showSignature`, a
`.mailmap` file named in config, `core.attributesFile` or
`blame.ignoreRevsFile` have no effect in git-ui.

## "Too many failed logins" (429)

After ten wrong passwords from one address within five minutes, git-ui stops
checking passwords from that address until the five minutes are over
(`Retry-After` says how long). Requests without any credentials do not count.
If everyone is locked out at once, the server sees one address for all
clients: it is behind a proxy without `TRUST_PROXY`. Docker compose sets
`TRUST_PROXY=1` for its own nginx; add one for every further proxy.

## The browser keeps asking for a password

Basic auth is on when both `AUTH_USERNAME` and `AUTH_PASSWORD` are set. Setting
only one of them, or a password under 8 characters, stops the server at start
with `Invalid environment: …` in its log. To turn auth off, leave both empty.

## "dubious ownership" when running git yourself

git-ui trusts each repository for the single command it runs, so it can read
folders owned by another user (common with docker volumes). Your own shell
does not get that exception. Run git as the owner, or trust the folder once:

```bash
git config --global --add safe.directory /path/to/repo
```

## Only 200 branches are listed

The branches page and the branch selector show the 200 branches with the
most recent commits. Older branches still work: open
`/<repo>/tree/<branch>` directly and every page will use that branch.

## `git push` fails with 403

Pushing is off unless the server runs with `WRITE_ACCESS=true` (and a
login). Cloning and fetching work without it.

## "branch is currently checked out"

The repository is a clone with a work tree, and you pushed to the branch it
has checked out (in its main folder or any `git worktree`). git-ui never
updates a work tree, so it refuses like git does by default, whatever the
repository's `receive.denyCurrentBranch` says. Push to another branch, or
serve a bare repository (`git clone --bare`).

## A push fails with "unpacker error" or "fsck error"

"unable to create temporary object directory" or "Permission denied" means
the server's user cannot write to the repository: with docker that is uid
1000, and `REPOS_PATH` must be writable by it. "fsck error" means one of the
pushed objects is malformed; git-ui checks every object it receives.
"pack exceeds maximum allowed size" means the push is larger than
`PUSH_MAX_MB`.

## "changed in the meantime" (409) when deleting a branch or tag

Someone pushed to it after the page was loaded. Reload the page, check the
new commit, and delete again if you still mean to.

## Hooks do not run after a push

That is deliberate: git-ui never runs programs from a repository, hooks
included.
