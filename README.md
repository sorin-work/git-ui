# git-ui

A fast web interface for browsing the git repositories on a machine or
server, which can also take pushes. Point it at a folder of repositories and
get:

- a repository list with descriptions and latest activity
- a file browser for any branch, tag or commit, with syntax highlighting,
  rendered Markdown, the last commit of every file and a go-to-file finder (`t`)
- commit history with message, author and path filters (following renames)
- commit pages with unified or side-by-side diffs
- blame, compare, code search, contributor insights and a language breakdown
- branches (with how far ahead/behind the default branch they are) and tags
- raw files and zip/tar.gz downloads of any ref
- `git clone` and `git fetch` over HTTP, and `git push` when you allow it,
  with new repositories, branches and tags created from the browser
- dark mode and a layout that works on phones

It only writes to your repositories when you turn writing on
(`WRITE_ACCESS`), and does not need a database.

## How it works

```
apps/
  server/   Fastify API that runs `git` (no shell) against REPOS_DIR
  web/      Vue 3 single-page app
```

The server shells out to the `git` binary with argument arrays (never a shell)
and validates every ref and path it receives. A repository's own config is
not trusted either: anything in it that could make git run a program is
switched off. Repositories are the direct
subdirectories of `REPOS_DIR`; both bare repositories (`project.git`) and
regular clones work. [docs/architecture.md](docs/architecture.md) has the
details.

## Running with docker

```bash
docker compose up -d --build
```

Open http://localhost:8090. Out of the box the server fills a docker volume
with three demo repositories. To browse your own, create a `.env` next to
`docker-compose.yml`:

```bash
REPOS_PATH=/home/me/code   # folder with your repositories
SEED_DEMO=false
WEB_PORT=8090
# AUTH_USERNAME=admin
# AUTH_PASSWORD=a-long-password
```

The server container runs as uid 1000 and only needs read access to that
folder, unless you allow pushes (below). Anyone who can write to it can publish repositories, so it must only
be writable by people who may read whatever the server can read: git-ui
leaves out repositories whose git data points outside the folder, but that
check is defence in depth, not a boundary.

## Running locally

You need Node 22+ and git 2.30+.

```bash
npm install

# Point the server at a folder with some repositories in it
cp apps/server/.env.example apps/server/.env
# edit REPOS_DIR, e.g. REPOS_DIR=/home/me/code

npm run dev
```

Open http://localhost:5174. The API listens on :4100 and the Vite dev server
proxies `/api` to it. `npm run seed -w apps/server` creates the demo
repositories in `REPOS_DIR` if you want something to click through.

## Cloning and pushing

Every repository can be cloned and fetched over HTTP from the address you
open git-ui at, with the same login: the repository page's **Clone** button
shows the URL.

```bash
git clone http://localhost:8090/<name>.git
```

Pushing is off until you set `WRITE_ACCESS=true`, which also needs
`AUTH_USERNAME` and `AUTH_PASSWORD` (the server will not start without them).
The server's user then needs write access to `REPOS_DIR`, and objects it
receives belong to that user. Pushes run without any hooks, check every
object (`receive.fsckObjects`), are limited to `PUSH_MAX_MB`, and never
update the branch a clone has checked out. A repository's own
`receive.denyNonFastForwards` and `receive.denyDeletes` still apply. git
asks for the password like any HTTPS remote; a credential helper can keep
it. Without HTTPS in front of git-ui the password travels in clear text.

With writing on, the home page has a **New repository** button. It creates
an empty bare repository `REPOS_DIR/<name>.git` (no sample hooks), and the
repository's page then shows how to push to it. The branches and tags
pages get buttons to create and delete them; a delete only goes ahead while
the branch or tag still points where the page showed it, and the default
branch and branches checked out in a clone are never deleted. Annotated tags
and reflog entries are written as `WRITE_NAME <WRITE_EMAIL>`.

## Configuration

The server reads these environment variables (or `apps/server/.env`):

| Variable                  | Default            | Description                                                                     |
| ------------------------- | ------------------ | ------------------------------------------------------------------------------- |
| `REPOS_DIR`               | `./repos`          | Folder whose subdirectories are the repositories to serve                       |
| `PORT`                    | `4100`             | API port                                                                        |
| `HOST`                    | `0.0.0.0`          | Interface to listen on                                                          |
| `LOG_LEVEL`               | `info`             | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                  |
| `SEED_DEMO`               | `false`            | Create demo repositories on start when `REPOS_DIR` has none                     |
| `AUTH_USERNAME`           |                    | With `AUTH_PASSWORD`, require HTTP basic auth (not for `/api/health`)           |
| `AUTH_PASSWORD`           |                    | At least 8 characters; set both or neither                                      |
| `TRUST_PROXY`             |                    | Believe `X-Forwarded-For` from a proxy: a hop count (`1`), addresses, or `true` |
| `GIT_MAX_PROCESSES`       | twice the CPUs     | git processes running at once; more wait in line                                |
| `GIT_QUEUE_TIMEOUT_MS`    | `10000`            | How long a request waits for a git process before a 503                         |
| `CACHE_MAX_MB`            | `256`              | Roughly how much memory cached git results may use                              |
| `ARCHIVE_MAX_CONCURRENT`  | `2`                | zip and tar.gz downloads running at once                                        |
| `ARCHIVE_TIMEOUT_MS`      | `600000`           | A download still running after this is stopped                                  |
| `WRITE_ACCESS`            | `false`            | Allow `git push`; needs `AUTH_USERNAME` and `AUTH_PASSWORD`                     |
| `PUSH_MAX_MB`             | `1024`             | The largest push accepted                                                       |
| `WRITE_NAME`              | `AUTH_USERNAME`    | Who git-ui writes as: tagger of annotated tags                                  |
| `WRITE_EMAIL`             | `<user>@localhost` | The email that goes with `WRITE_NAME`                                           |
| `TRANSFER_MAX_CONCURRENT` | `4`                | Clones, fetches and pushes running at once                                      |
| `TRANSFER_TIMEOUT_MS`     | `600000`           | A clone, fetch or push still running after this is stopped                      |

With a login, ten wrong passwords from one address within five minutes lock
that address out (429) until the five minutes have passed. Behind a reverse
proxy every request comes from the proxy's address, so set `TRUST_PROXY` to
the number of proxies in front of the server (docker compose sets `1` for its
nginx). Never set it when the server can be reached directly: clients could
then pick their own address.

Docker compose adds `REPOS_PATH` (host folder mounted as `REPOS_DIR`, a named
volume when unset) and `WEB_PORT`, and defaults `SEED_DEMO` to `true`.

## Keyboard shortcuts

`t` jumps to a file, `/` focuses the search or filter box, shift-click selects
a range of lines and `?` lists them all.

## Documentation

- [docs/api.md](docs/api.md): the JSON API the web app is built on
- [docs/architecture.md](docs/architecture.md): how the server and web app work
- [docs/troubleshooting.md](docs/troubleshooting.md): missing repositories,
  timeouts, permissions
- [ROADMAP.md](ROADMAP.md): what I might add next

## Scripts

| Command             | What it does                     |
| ------------------- | -------------------------------- |
| `npm run dev`       | Server and web app in watch mode |
| `npm test`          | Server and web tests             |
| `npm run typecheck` | TypeScript and vue-tsc           |
| `npm run lint`      | ESLint                           |
| `npm run build`     | Production builds                |
