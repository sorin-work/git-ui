# API reference

Every endpoint is a `GET` under `/api` and returns JSON unless noted. The
few that change something are listed under [Writes](#writes) and need
`WRITE_ACCESS=true`. git's own HTTP protocol, for clone, fetch and push, is
served next to the API (see the end of this page).

## Conventions

- `:repo` is the repository's directory name without a trailing `.git`.
- `ref` accepts a branch, tag or commit sha, looked up in this order: a full
  sha, a branch, a tag, then a sha of at least 7 characters (looked up among
  objects only, never as a ref name). So `v1` is the
  branch when a branch and a tag are both called `v1`; `refs/tags/v1` (or
  `refs/heads/v1`) picks one explicitly. Nothing else is accepted: no
  `refs/remotes/…`, `refs/stash`, `@` or `heads/x`. Without `ref` the
  repository's default branch is used, or `HEAD` when it is detached. Refs
  containing `..`, `@{`, spaces or a leading `-` are rejected with 400.
  Responses that return `ref` also return `kind`: `branch`, `tag` or
  `commit`.
- `path` is relative to the repository root (`src/lib`, no leading slash).
  It is always a literal path: `*`, `?` and `:(…)` pathspec magic have no
  special meaning. Paths with `..` segments or control characters are
  rejected with 400.
- Dates are ISO 8601 strings as git prints them (with the author's offset).
- Errors look like `{ "error": { "code": "not_found", "message": "…" } }`:

  | Status | `code`                   | When                                                         |
  | ------ | ------------------------ | ------------------------------------------------------------ |
  | 400    | `validation_error`       | A query parameter is missing or invalid                      |
  | 400    | `bad_request`            | Unsafe ref or path, or a folder where a file is needed       |
  | 401    | `unauthorized`           | Basic auth is enabled and credentials are missing            |
  | 403    | `forbidden`              | A write while writing is off (`WRITE_ACCESS`)                |
  | 403    | `cross_site`             | A write sent by a page of another site                       |
  | 404    | `not_found`              | Unknown repository, ref, file or folder                      |
  | 409    | `ambiguous`              | An abbreviated sha matches more than one commit              |
  | 409    | `conflict`               | The name is taken                                            |
  | 409    | `stale`                  | The branch or tag moved since the page showed it             |
  | 409    | `protected`              | The default branch, or one checked out in a work tree        |
  | 413    | `too_large`              | git's output is larger than the server buffers               |
  | 415    | `unsupported_media_type` | A write whose body is not JSON                               |
  | 422    | `unsafe_tree`            | An archive of this tree would unpack outside its folder      |
  | 429    | `too_many_attempts`      | Ten wrong passwords from this address; see `Retry-After`     |
  | 503    | `busy`                   | Too much git work at once; retry after `Retry-After` seconds |
  | 504    | `timeout`                | git took longer than 15 seconds                              |

## Endpoints

| Path                            | Query                                                    | Returns                                                        |
| ------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------- |
| `/api/health`                   |                                                          | `{ status }`, never needs auth                                 |
| `/api/settings`                 |                                                          | `{ writeAccess }`                                              |
| `/api/repos`                    |                                                          | `{ repos: RepoSummary[] }`                                     |
| `/api/repos/:repo`              |                                                          | `{ repo }` with `branches` and `tags` counts                   |
| `/api/repos/:repo/tree`         | `ref`, `path`                                            | `{ ref, commit, path, entries }`, folders first                |
| `/api/repos/:repo/tree/latest`  | `ref`, `path`                                            | `{ commit, path, commits: { [entryName]: CommitBrief } }`      |
| `/api/repos/:repo/files`        | `ref`                                                    | `{ files: string[], truncated }`, every file path              |
| `/api/repos/:repo/blob`         | `ref`, `path`                                            | File details and `content` (null for binary or > 1 MB files)   |
| `/api/repos/:repo/raw`          | `ref`, `path`, `download=1`                              | The file's bytes (see below)                                   |
| `/api/repos/:repo/blame`        | `ref`, `path`                                            | `{ lines: [{ number, content, sha }], commits: { [sha]: … } }` |
| `/api/repos/:repo/commits`      | `ref`, `path`, `author`, `q`, `page`, `pageSize` (≤ 100) | `{ items, page, pageSize, hasMore }`                           |
| `/api/repos/:repo/commits/:sha` |                                                          | `{ commit, files, stats }`; `files` is the parsed diff         |
| `/api/repos/:repo/compare`      | `base`, `head` (both required)                           | `{ aheadBy, behindBy, commits, files, stats, truncated }`      |
| `/api/repos/:repo/branches`     |                                                          | `{ defaultBranch, branches }` with `ahead`/`behind`            |
| `/api/repos/:repo/tags`         |                                                          | `{ tags }`, newest first                                       |
| `/api/repos/:repo/search`       | `q` (≥ 2 chars), `ref`, `path`, `case=1`                 | `{ matches: [{ path, line, text }], truncated }`               |
| `/api/repos/:repo/insights`     | `ref`                                                    | `{ contributors, activity }`, 52 weeks of commit counts        |
| `/api/repos/:repo/languages`    | `ref`                                                    | `{ languages: [{ name, color, bytes, percent }] }`             |
| `/api/repos/:repo/archive`      | `ref`, `format=zip\|tar.gz`                              | A download of the files at that ref (see below)                |

### Notes

**History.** `author` and `q` are matched as plain text, case-insensitively.
Author and committer names and emails have `.mailmap` applied, as in the
contributors list.
When `path` is a single file its history follows renames.

**Diffs.** Each file has `status` (`added`, `deleted`, `modified`, `renamed`,
`copied`), `oldPath` for renames, `additions`, `deletions`, `binary` and
`hunks`. Every line carries `oldLine`/`newLine` numbers; a line followed by
"No newline at end of file" has `noNewline: true`.

**Compare** works like a pull request: the diff is taken from the merge base
of `base` and `head`, and lists at most 250 commits.

**Raw files** are served as images only for raster formats and SVG; everything
else is `text/plain` or `application/octet-stream`. Every raw response carries
`X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`,
so HTML or SVG committed to a repository can never run scripts on git-ui's
origin.

**Languages** are counted by file size and recognised by extension. Lock
files, minified files and `node_modules`, `vendor`, `dist`, `build` and
`coverage` folders are left out, and languages under 1% are grouped as
`Other`.

**Search** is a literal (not regex) `git grep` at the given ref, skipping binary
files, with at most 20 matches per file and 300 in total.

**Archives** hold the files exactly as stored in git, with their modes and
symlinks, under a `<repo>-<ref>/` folder. The server builds them itself, so
`export-ignore` and `export-subst` attributes are not applied. Names and
symlink targets are kept as the bytes git stores. A zip is limited to 65,534
entries, about 4 GB and files of 100 MB (there is no zip64, and each file is
compressed in memory); bigger repositories get 413 and should use `tar.gz`,
which streams. A tree that git itself would refuse to check out gets 422
before anything is sent: a path with a `..`, `.` or empty component or a
`.git` folder, the same path twice, anything below a symlink, or a symlink to
an absolute path or out of the archive. If reading the repository fails
after the download has started, the connection is closed before the archive
is complete.

## Writes

Requests that change something are refused with 403 `forbidden` unless the
server runs with `WRITE_ACCESS=true`. Because a browser sends the basic auth
credentials with any request to the site, even one another site's page
makes, a write must also:

- come from git-ui's own pages: when the browser sends `Sec-Fetch-Site` it
  must be `same-origin` (or `none`), otherwise an `Origin` header must match
  `Host`. Scripts and tools that send neither are accepted (they still need
  the login). Otherwise 403 `cross_site`.
- send its body as `Content-Type: application/json`, or get 415.

| Method   | Path                                   | Body                                     | Returns                                 |
| -------- | -------------------------------------- | ---------------------------------------- | --------------------------------------- |
| `POST`   | `/api/repos`                           | `name`, `description?`, `defaultBranch?` | 201 `{ repo: RepoSummary }`             |
| `POST`   | `/api/repos/:repo/branches`            | `name`, `from?`                          | 201 `{ branch: { name, sha } }`         |
| `DELETE` | `/api/repos/:repo/branches?name=&sha=` |                                          | 204                                     |
| `POST`   | `/api/repos/:repo/tags`                | `name`, `target?`, `message?`            | 201 `{ tag: { name, sha, annotated } }` |
| `DELETE` | `/api/repos/:repo/tags?name=&sha=`     |                                          | 204                                     |

**New repositories** are created empty and bare, as `REPOS_DIR/<name>.git`.
`name` follows the rules for repository names (letters, digits, `.`, `_`,
`-`, not starting with `.`) without a `.git` ending, and may not be one the
web app uses itself (`api`, `assets`, …); 400 otherwise. A name is taken (409
`conflict`) when a folder `<name>` or `<name>.git` exists. The description
becomes one line in the `description` file; `defaultBranch` is `main`
unless given.

**Branches and tags.** `from` and `target` take a ref like everywhere else
and default to the default branch. New names must pass `git
check-ref-format` and the API's ref rules, and may not be `HEAD`, start with
`refs/` or be a full sha (400). An existing name, or one that clashes with
one (`a` against `a/b`), is 409 `conflict`; nothing is ever moved. A tag
with a non-empty `message` is annotated, never signed, with `WRITE_NAME` and
`WRITE_EMAIL` as the tagger. A delete names the commit the page showed in
`sha` (for a tag, the commit it points to) and is 409 `stale` when the ref
points elsewhere by then. The default branch and branches checked out in a
work tree are 409 `protected`.

## git over HTTP

git's smart HTTP protocol is served at `/<repo>.git`, outside `/api`, for
`git clone`, `fetch`, `pull` and `push`. It is the same protocol GitHub and
`git http-backend` speak; protocol v2 is used when the client asks for it.

| Method | Path                                             | What                                   |
| ------ | ------------------------------------------------ | -------------------------------------- |
| `GET`  | `/<repo>.git/info/refs?service=git-upload-pack`  | The refs, at the start of every fetch  |
| `POST` | `/<repo>.git/git-upload-pack`                    | A fetch: what the client wants and has |
| `GET`  | `/<repo>.git/info/refs?service=git-receive-pack` | The refs, at the start of every push   |
| `POST` | `/<repo>.git/git-receive-pack`                   | A push: the ref updates and their pack |

- The same login as the rest of the app applies; git asks for it after the
  first 401.
- Both `receive-pack` requests answer 403 unless the server runs with
  `WRITE_ACCESS=true`. `info/refs` without `service` (git's old "dumb"
  protocol) is 403 too.
- `POST` bodies must have exactly the `application/x-git-…-request` type
  git sends (415 otherwise), and may be gzipped.
- At most `TRANSFER_MAX_CONCURRENT` requests run at once (others wait up to
  `GIT_QUEUE_TIMEOUT_MS`, then 503), each for at most
  `TRANSFER_TIMEOUT_MS`.
- A push that git refuses (a checked-out branch, a non-fast-forward the
  repository forbids, an object that fails `fsck`, more than `PUSH_MAX_MB`)
  is still a 200: git's report in the body says which refs were rejected
  and why, and `git push` prints it.
