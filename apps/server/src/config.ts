import { availableParallelism } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/** Empty variables (e.g. `AUTH_USERNAME=` from docker compose) count as not set. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(4100),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Directory whose subdirectories are the repositories to serve. */
  REPOS_DIR: z.string().min(1).default('./repos'),
  /** Protect the API with HTTP basic auth when both are set. */
  AUTH_USERNAME: optional(z.string().min(1)),
  AUTH_PASSWORD: optional(z.string().min(8, 'AUTH_PASSWORD must be at least 8 characters')),
  /** git processes running at once, and how long a call may wait for one. */
  GIT_MAX_PROCESSES: z.coerce
    .number()
    .int()
    .min(1)
    .default(2 * availableParallelism()),
  GIT_QUEUE_TIMEOUT_MS: z.coerce.number().int().min(0).default(10_000),
  /** Memory for cached git results (trees, files, diffs, blame), roughly. */
  CACHE_MAX_MB: z.coerce.number().int().min(0).default(256),
  /** Archive downloads running at once, and how long one may take. */
  ARCHIVE_MAX_CONCURRENT: z.coerce.number().int().min(1).default(2),
  ARCHIVE_TIMEOUT_MS: z.coerce.number().int().min(1).default(600_000),
  /** Allow pushes (and later other writes). Needs AUTH_USERNAME/AUTH_PASSWORD. */
  WRITE_ACCESS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Who git-ui writes as (tags, reflogs). Default: AUTH_USERNAME. */
  WRITE_NAME: optional(
    z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^<>\n]+$/, 'no <, > or line breaks'),
  ),
  WRITE_EMAIL: optional(
    z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^<>\s]+$/, 'no <, > or spaces'),
  ),
  /** The largest push git accepts, in megabytes (receive.maxInputSize). */
  PUSH_MAX_MB: z.coerce.number().int().min(1).default(1024),
  /** Clones, fetches and pushes running at once, and how long one may take. */
  TRANSFER_MAX_CONCURRENT: z.coerce.number().int().min(1).default(4),
  TRANSFER_TIMEOUT_MS: z.coerce.number().int().min(1).default(600_000),
  /**
   * Whose X-Forwarded-For to believe: empty (nobody), "true" (anyone), a
   * number of proxy hops, or a comma-separated list of proxy addresses.
   */
  TRUST_PROXY: z.string().default(''),
  /** Create sample repositories on startup when REPOS_DIR has none. */
  SEED_DEMO: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export interface Config {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  reposDir: string;
  seedDemo: boolean;
  git: { maxProcesses: number; queueTimeoutMs: number };
  cacheMaxMb: number;
  archives: { maxConcurrent: number; timeoutMs: number };
  /** Whether pushes (and other writes) are allowed. Only ever true with `auth`. */
  writeAccess: boolean;
  /** The tagger of annotated tags and committer of reflog entries. */
  identity: { name: string; email: string };
  transfers: { maxConcurrent: number; timeoutMs: number; pushMaxBytes: number };
  auth: { username: string; password: string } | null;
  trustProxy: TrustProxy;
}

/** Fastify's `trustProxy`: all, none, listed addresses, or the first n hops. */
export type TrustProxy = boolean | string | ((address: string, hop: number) => boolean);

/** TRUST_PROXY as Fastify's `trustProxy` option. */
export function parseTrustProxy(value: string): TrustProxy {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === 'false') return false;
  if (trimmed === 'true') return true;
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    return (_address, hop) => hop < hops;
  }
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new Error(`Invalid environment: ${problems}`);
  }
  const e = parsed.data;
  if (Boolean(e.AUTH_USERNAME) !== Boolean(e.AUTH_PASSWORD)) {
    throw new Error('Invalid environment: set both AUTH_USERNAME and AUTH_PASSWORD, or neither');
  }
  if (e.WRITE_ACCESS && !e.AUTH_USERNAME) {
    throw new Error(
      'Invalid environment: WRITE_ACCESS needs a login, set AUTH_USERNAME and AUTH_PASSWORD',
    );
  }
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    reposDir: path.resolve(e.REPOS_DIR),
    seedDemo: e.SEED_DEMO,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    git: { maxProcesses: e.GIT_MAX_PROCESSES, queueTimeoutMs: e.GIT_QUEUE_TIMEOUT_MS },
    cacheMaxMb: e.CACHE_MAX_MB,
    archives: { maxConcurrent: e.ARCHIVE_MAX_CONCURRENT, timeoutMs: e.ARCHIVE_TIMEOUT_MS },
    writeAccess: e.WRITE_ACCESS,
    identity: {
      name: e.WRITE_NAME ?? (e.AUTH_USERNAME?.replace(/[<>\n]/g, '') || 'git-ui'),
      email: e.WRITE_EMAIL ?? `${(e.AUTH_USERNAME ?? 'git-ui').replace(/[<>\s]/g, '')}@localhost`,
    },
    transfers: {
      maxConcurrent: e.TRANSFER_MAX_CONCURRENT,
      timeoutMs: e.TRANSFER_TIMEOUT_MS,
      pushMaxBytes: e.PUSH_MAX_MB * 1024 * 1024,
    },
    auth:
      e.AUTH_USERNAME && e.AUTH_PASSWORD
        ? { username: e.AUTH_USERNAME, password: e.AUTH_PASSWORD }
        : null,
  };
}
