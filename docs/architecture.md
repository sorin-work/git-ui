# Architecture

git-ui is two small programs: a JSON API that reads repositories by running
`git`, and a single-page app that renders what the API returns. There is no
database and no background job; every page is computed from the repositories
on disk when it is requested.

```
browser ──► web (Vue SPA, served by Vite in dev or nginx in docker)
               │  /api/*, and /<name>.git/* for git clients
               ▼
            server (Fastify) ──► git (child process, no shell) ──► REPOS_DIR/*
```

## Server (`apps/server`)

### Finding repositories

`RepoRegistry` (`src/git/repos.ts`) lists the direct subdirectories of
`REPOS_DIR` on every request. A directory counts as a repository when it has a
`.git` folder or file (a regular clone, worktree or submodule) or looks like a
bare repository (`HEAD`, `objects/` and `refs/`). The URL name is the
directory name without a trailing `.git`. Hidden directories are skipped, and
symlinks are only followed when they resolve to a directory inside
`REPOS_DIR`.

A repository's git data can live somewhere else than its folder: a `.git`
file names its git directory, a linked worktree's `commondir` names the main
repository, `objects/info/alternates` adds other object stores, and any file or folder
in the git directory can be a symlink. `escapeReason` resolves all of these
and leaves the repository out unless every one is inside `REPOS_DIR`:
alternates recursively (relative entries against the real path of the
objects folder, as git does), every entry under `refs/`, `logs/` and
`objects/` (including `pack/` and `info/`), and `HEAD`, `config`, `index`,
`packed-refs`, `shallow` and `info/grafts`. A link that leads nowhere is
refused too, since it could be pointed anywhere later. The walk stops after
100,000 entries or 3 seconds and refuses the repository, which mostly means
a repository with a huge number of loose objects (`git gc` packs them). Each repository left out is logged once with the reason.
Worktrees and alternates between repositories that are both in `REPOS_DIR`
keep working.

This check is defence in depth, not a security boundary. It runs when a
repository is looked up and git reads the files a moment later, so someone
who can write to `REPOS_DIR` can swap a link in between. `REPOS_DIR` must
only be writable by people who may read everything the server's user can
read.

Listing on every request keeps things simple: repositories added or removed
on disk show up without a restart, and a directory listing is cheap next to
the git commands that follow.

### Running git

All git access goes through `src/git/run.ts`:

- `git()` collects stdout as text, `gitBuffer()` as bytes (images, raw files)
  and `gitProcess()` gives a process with pipes for `cat-file --batch`
  (archives).
- Arguments are always an array passed to `execFile`/`spawn`; nothing is ever
  interpolated into a shell command.
- A repository's config is input like anything else, so every call pins the
  settings that could make git run a program or change its output with `-c`
  options, which beat the repository's own config (`PINNED_CONFIG` in
  `run.ts`): the pager, hooks, `core.fsmonitor`, signature checks and the gpg
  programs, colors, diff prefixes, the log encoding, the grep column and the
  files config could point at outside the repository (`core.attributesFile`,
  `diff.orderFile`, `mailmap.file`). `show`, `log` and
  `diff` also get `--no-textconv --no-ext-diff`, `grep` gets
  `--no-textconv`, and `blame` gets `--no-textconv --no-ignore-revs-file`, so
  a repository's `.gitattributes` cannot invoke an external program.
- git starts with an empty environment plus `PATH`, `TMPDIR` and the
  variables we set. Nothing like `GIT_DIR` or `GIT_CONFIG_PARAMETERS` from the
  server's own environment reaches it, `HOME` is not passed, and
  `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_ATTR_NOSYSTEM`
  keep the host's config out too. `GIT_NO_REPLACE_OBJECTS` makes a sha always
  show that commit, and `GIT_OPTIONAL_LOCKS=0` keeps git from writing even an
  index.
- Archives are not made by `git archive`, which runs the filter driver a
  file's attributes name and the compressor `tar.<format>.command` names,
  both chosen by the repository. `src/git/archive.ts` lists the files with
  `ls-tree -r -t -z --long`, reads their content with `cat-file --batch`
  (neither looks at attributes) and writes the tar or zip itself
  (`src/lib/tar.ts`, `src/lib/zip.ts`), keeping file modes, symlinks and the
  `<repo>-<ref>/` folder. `export-ignore` and `export-subst` are not applied.
  The end of the archive is only written after `cat-file` has exited
  cleanly; if reading fails halfway, the stream errors and the connection is
  cut, so a broken download never looks complete.
- Two settings can still make git read files on the host that are not in the
  repository: `include.path` (and `includeIf`) in a repository's config, and
  attribute files. Includes only add config, which is pinned where it
  matters, so all they reveal is whether a file exists.
  `core.attributesFile` is pinned to `/dev/null`.
- git runs with `GIT_DIR` set to the checked git directory and
  `GIT_WORK_TREE` (and its working directory) set to an empty folder of the
  server's own (`emptyWorkTree`). There is no discovery, so a repository that
  disappears between the listing and the call is an error rather than
  whatever repository sits further up, `core.worktree` in a repository's
  config cannot point git at a folder elsewhere, and no file of a checkout
  is ever read: nothing git-ui runs needs a work tree. `.mailmap` comes from
  `HEAD` for every repository (`mailmap.blob`), so a checked-out `.mailmap`
  that is a symlink out of `REPOS_DIR` (git before 2.32 follows it) is never
  opened.
- `safe.directory` is set to the repository being read, for that call only.
  Repositories mounted into a container usually belong to a different user,
  and git would otherwise refuse to open them ("dubious ownership").
- Commands time out after 15 seconds and may print at most 32 MB. Both
  failures become `GitError`s that the error handler turns into 504 and 413.
- At most `GIT_MAX_PROCESSES` git processes run at once (`gitSlots`, a
  semaphore in `src/lib/semaphore.ts`); the rest wait in line, and a call
  that waited `GIT_QUEUE_TIMEOUT_MS` fails with a `BusyError`, which the
  error handler turns into 503 with `Retry-After`. Each request carries an
  `AbortSignal` (`src/lib/request-context.ts`, an AsyncLocalStorage set in
  an `onRequest` hook) that `run()` picks up: it aborts when the client goes
  away or the request fails, so the request's queued git calls leave the
  queue and running ones are killed, including the other calls of a page
  that runs several at once. Cached loads run outside the request
  (`requestContext.exit`), because other requests may be waiting for the
  same result. An abort is logged at info level and answered 503
  `aborted`. Downloads have their own
  limit (`ARCHIVE_MAX_CONCURRENT`) and time limit (`ARCHIVE_TIMEOUT_MS`), and
  are stopped, with git, when the client goes away. The branches page counts
  ahead and behind for every branch in one `for-each-ref` walk
  (`%(ahead-behind:...)`) when git is 2.41 or newer, and with one `rev-list`
  per branch before that.

### Cloning and pushing

`src/routes/transfer.ts` serves git's smart HTTP protocol at
`/<name>.git/info/refs`, `git-upload-pack` and `git-receive-pack`. Rather
than `git http-backend`, a CGI whose environment and headers would have to
be translated both ways, it runs `git upload-pack` or `git receive-pack`
with `--stateless-rpc` (and `--advertise-refs` for `info/refs`) on the
checked git directory, through the same `invocation()` as every other call:
pinned config, empty environment, empty work tree. `src/git/transfer.ts`
streams the request body (gunzipped when git compressed it) into git and
git's output back, writing the `# service=` header that v0 and v1 clients
expect. The `Git-Protocol` header becomes `GIT_PROTOCOL` when it holds only
`key=value` pairs.

Fetching only reads and is always on. Pushing needs `WRITE_ACCESS`, which
the config refuses without a login. `receive-pack` gets more pinned config
on top of `PINNED_CONFIG`, whose `core.hooksPath=/dev/null` already keeps
every hook from running:

- `receive.fsckObjects=true`, so malformed objects and `.gitmodules` tricks
  aimed at later clones are refused;
- `receive.denyCurrentBranch=refuse` and `receive.denyDeleteCurrent=refuse`:
  a repository's own `updateInstead` would check pushed files out into its
  work tree, running the smudge filters its attributes name;
- `receive.maxInputSize` from `PUSH_MAX_MB`.

A repository's settings that only refuse more (`denyNonFastForwards`,
`denyDeletes`, `hideRefs`) still apply, and so does `receive.autogc`, which
starts a detached `git gc --auto` after a push and keeps the number of loose
objects under the limit of the repository check above.

Transfers stream for as long as they take, so like downloads they have
their own limit (`TRANSFER_MAX_CONCURRENT`, `TRANSFER_TIMEOUT_MS`) rather
than holding git slots, and git is killed when the client goes away. If git
fails before writing anything the request gets a JSON error; once it has
written, its own report goes to the client and the response ends.

Basic auth credentials are sent by a browser with any request to the site,
so a page elsewhere could POST to `git-receive-pack`. Only the exact
`application/x-git-receive-pack-request` type is accepted, which a browser
will not send to another origin without a CORS preflight, and the server
answers none.

### Writes from the web app

Requests under `/api` that are not `GET`, `HEAD` or `OPTIONS` go through
`writeRefusal` (`src/lib/write-guard.ts`) in an `onRequest` hook, after
basic auth and before the body is parsed. They are refused unless
`WRITE_ACCESS` is on, the browser says the request comes from the same
origin (`Sec-Fetch-Site`, or `Origin` against `Host` for browsers without
it), and a body is JSON. Basic auth alone would not do: a browser sends the
credentials with any request to the site, including a form another site
submits, and JSON from another origin needs a CORS preflight the server
never answers.

New repositories (`src/git/create.ts`) are made with `mkdir` without
`recursive`, so only one of two requests for the same name gets the folder,
then `git init --bare --template=`, which copies nothing from the host's
templates. A failed init removes the folder again. The registry lists
`REPOS_DIR` on every request, so the repository shows up at once.

Branches and tags (`src/git/write-refs.ts`) change with one `update-ref`
that names the value it replaces: the empty string when creating, so an
existing ref is never moved, and the object the ref held when deleting,
after checking that it still points to the commit the page showed. A push
in between makes git refuse, which becomes a 409. Annotated tags are made
by `git tag` with `tag.gpgSign` and `tag.forceSignAnnotated` pinned off.
Deleting the default branch, or a branch with a `%(worktreepath)` (checked
out in a clone or any of its worktrees), is refused, for the same reason
`receive-pack` refuses to move it. Branch and tag lists are never cached, so
changes show at once.

Refs and paths from the query string are validated before they reach git
(`src/git/validate.ts`). Refs may only use letters, digits and `._/@+-`, and
may not start with `-` or contain `..` or `@{`; paths may not contain `.` or
`..` segments, backslashes or control characters. Refs are then resolved to a
full commit sha in a fixed order (`refCandidates` in `src/git/resolve.ts`):
full sha, `refs/heads/<name>`, `refs/tags/<name>`, abbreviated sha, each with
`rev-parse --verify --end-of-options`. git's own lookup would let a tag beat
a branch of the same name and accept `refs/stash`, `@` or remote branches.

After that, git only ever sees revisions that are resolved shas. Every
command that names one puts `--end-of-options` before it (tested on git 2.30
and 2.43), except `blame` and `grep`, which reject that flag even in 2.43;
they get the sha through `assertFullSha`, which throws on anything else.
Paths always come after `--`, and `GIT_LITERAL_PATHSPECS=1` makes them plain
paths, so `*.md` or `:(exclude)src` in a request match only a file of that
name.

### Parsing

Output formats are chosen to be unambiguous rather than readable:

| Data         | Command                                       | Why                                                         |
| ------------ | --------------------------------------------- | ----------------------------------------------------------- |
| Trees        | `ls-tree --long -z`                           | NUL separators, so any file name round-trips                |
| History      | `log -z --format=…%x1f…`                      | Unit-separated fields; subjects can contain anything        |
| Diffs        | `show`/`diff --find-renames`                  | Parsed into files, hunks and numbered lines                 |
| Blame        | `blame --porcelain`                           | Commit details appear once, lines reference them            |
| Search       | `grep -z --line-number -I --fixed-strings`    | Literal match, binary files skipped                         |
| Contributors | `shortlog -sne`, `log --format=%ct --max-age` | One year of commit times, bucketed into weeks on the server |

Names in history, commits, blame, the latest commit per file and the
contributors list all go through `.mailmap` (`%aN`/`%aE` in formats), so one
person shows up under one name everywhere, and the `author` filter matches
the mapped names (`--use-mailmap`, `log.mailmap=true`). `.mailmap` is read
from `HEAD`.

The activity chart reads one year back from the tip's commit date with
`--max-age`, which stops the walk at the first commit older than that. When
commit dates are out of order (a skewed clock, rebased history), commits
behind such an older one are not counted, so the chart can undercount; the
contributors list walks everything and is exact.

Each parser lives next to the command that feeds it in `src/git/` and has unit
tests with tricky input (quotes, tabs and newlines in names, no newline at end
of file, merges, renames).

### Caching

Anything addressed by a full commit sha never changes, so the routes for
trees, file contents, blame, commits and language stats cache their results in a
process-wide LRU (`src/lib/cache.ts`), bounded both by count (500 entries)
and by size (`CACHE_MAX_MB`, 256 MB). The size of each value is estimated
once when it resolves (`roughSize` walks it: two bytes per string
character, eight per number, a little per key and object), pending loads
count as nothing until then, and a value bigger than the whole budget is
not kept. Branch names are resolved on every request and only then looked
up in the cache, so new pushes are visible immediately. Failed lookups are
never cached.

### Routes and errors

Routes (`src/routes/`) validate their query with zod, call into `src/git/` and
return plain objects. Errors are thrown, never returned: `HttpError` for
expected failures, `GitError` from the runner, `ZodError` from validation. The
single error handler (`src/lib/error-handler.ts`) maps them to the
`{ error: { code, message } }` shape documented in [api.md](api.md). Only
timeouts and unexpected errors are logged.

Every API response gets `X-Content-Type-Options: nosniff`, and with a login
`Cache-Control: private` unless the route set its own. Basic auth
(`src/lib/basic-auth.ts`) counts failed logins per client address in memory
(`LoginThrottle`): ten within five minutes and the address gets 429 until
the window passes, without its passwords being checked. IPv6 clients are
counted by their /64. The address is
`request.ip`, which follows `X-Forwarded-For` only as far as `TRUST_PROXY`
allows.

The nginx in front of the web app adds a Content-Security-Policy
(`apps/web/security-headers.conf`): scripts only from the app itself (the
theme is set by `public/theme.js` instead of an inline script), styles only
from the app's stylesheet (Vue's `:style` bindings go through the CSSOM,
which the CSP allows, and markdown loses `<style>` and `style=` in
DOMPurify), images from the app, `data:` and any https site (README images),
no frames, no plugins, no forms. nginx's own 5xx pages get the same headers. It also sends
`Referrer-Policy: same-origin`, so links in a README do not tell other sites
which repository and branch someone was reading, plus `nosniff`,
`X-Frame-Options` and a Permissions-Policy that turns everything off. The
headers live in a snippet included in each location, because nginx drops
the server block's `add_header` lines in a location that has its own.

Raw file responses get `X-Content-Type-Options: nosniff` and a sandboxing CSP,
and only raster images and SVG are served with their real type, so a
committed HTML or SVG file cannot run script on git-ui's origin.

## Web app (`apps/web`)

- `src/api/` is a typed client for the endpoints above. `ApiError` carries the
  server's error code so pages can tell "not found" from "timed out".
- `src/composables/useAsync.ts` runs a request whenever its inputs change and
  ignores responses that arrive after a newer request, so fast navigation
  never shows stale data.
- `src/router.ts` maps URLs like `/:repo/blob/:ref/:path*`. Refs and paths are
  URL-encoded segment by segment (`src/lib/paths.ts`), so branch names with
  slashes and file names with `#` or spaces work. Everything except the
  repository list and file browser is loaded on demand.
- Code is highlighted with highlight.js on the client, skipped for files over
  200,000 characters or with lines over 3,000 characters. Markdown is rendered
  with marked and sanitized with DOMPurify; relative links and images are
  rewritten to point at the right page or raw file.
- Styling is one stylesheet (`src/styles.css`) with CSS variables for the
  light and dark themes; there is no component library.

## Testing

Server tests create real repositories in a temporary directory
(`apps/server/test/repo.ts`) and call routes through `app.inject`, so they
exercise the same git commands production does. Web tests mount components
with @vue/test-utils in jsdom and test the pure helpers in `src/lib/`
directly. CI runs lint, format check, typecheck, tests and builds for pushes
to `main` and for pull requests.
