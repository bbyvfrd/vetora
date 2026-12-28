import { z } from 'zod'

/** An S3 compatible bucket and a key to it; the buckets of backups carry a prefix before each name. */
const bucketSchema = z.object({
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
})

export type BucketConfig = z.infer<typeof bucketSchema>

/**
 * Runtime configuration, validated once at startup (spec 0001, "Configuration and secrets").
 * Only the variables the scaffold needs are listed; each later feature adds its own.
 */
const schema = z.object({
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** The one origin both apps are served from, e.g. https://app.example.com; Better Auth's baseURL and trusted origin. */
  PUBLIC_ORIGIN: z.url(),
  /** Signs Better Auth's session cookies: 32 characters or more, from the Kamal secrets (`openssl rand -base64 32`). */
  BETTER_AUTH_SECRET: z.string().min(32),
  /** The app role through the connection pooler: request traffic. */
  DATABASE_URL_POOLED: z.string().min(1),
  /** The app role on a direct connection: LISTEN and the worker (later features). */
  DATABASE_URL_DIRECT: z.string().min(1),
  /** The object storage where files live (platform/storage.ts): DigitalOcean Spaces, or the S3 server of compose.yaml. */
  ...bucketSchema.shape,
  /** The renderer beside the API, which prints the documents (platform/renderer.ts; ADR 0018). */
  RENDERER_URL: z.url(),
  SENTRY_DSN_API: z.string().optional(),
})

export type Config = z.infer<typeof schema>

export class ConfigError extends Error {
  constructor(readonly variables: string[]) {
    super(`Invalid or missing configuration: ${variables.join(', ')}`)
    this.name = 'ConfigError'
  }
}

let cached: Config | undefined

/** Parse and cache the environment. Throws ConfigError naming the variables (never their values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  cached ??= parse(schema, env)
  return cached
}

/**
 * What the migrate (and later provision) command needs, and the running API never reads
 * (spec 0001, "Configuration and secrets": Migrations).
 */
const migratorSchema = z.object({
  /** vetora_migrator on a direct connection, never the pooler: owns every schema, runs the migrations. */
  DATABASE_URL_MIGRATOR: z.string().min(1),
})

export type MigratorConfig = z.infer<typeof migratorSchema>

/** What `key-events` reads of every clinic, and the running API never does (ADR 0023). */
const readerSchema = z.object({
  /** vetora_backup on a direct connection: reads everything, writes nothing. */
  DATABASE_URL_BACKUP: z.string().min(1),
})

/** What the backup process and `restore` read besides. */
const backupSchema = readerSchema.extend({
  /** The public key backups are encrypted to (`age-keygen`); the private one is the operator's and on no server. */
  BACKUP_RECIPIENT: z.string().startsWith('age1'),
})

/** The bucket in the second region, and the second provider's, which is set once there is one. */
const BACKUP_BUCKETS = ['BACKUP_', 'OFFSITE_'] as const
const bucketVariables = (prefix: string) => Object.keys(bucketSchema.shape).map((name) => `${prefix}${name}`)

/** Every variable the API and its commands read; `deploy-secrets.test.ts` checks each is named wherever a server needs it. */
export const configVariables = [
  ...Object.keys(schema.shape),
  ...Object.keys(migratorSchema.shape),
  ...Object.keys(backupSchema.shape),
  ...BACKUP_BUCKETS.flatMap(bucketVariables),
]

/** Parse the command's environment. Throws ConfigError naming the variable (never its value). */
export function loadMigratorConfig(env: NodeJS.ProcessEnv = process.env): MigratorConfig {
  return parse(migratorSchema, env)
}

/** Parse the environment of a command that only reads. Throws ConfigError naming the variable (never its value). */
export function loadReaderConfig(env: NodeJS.ProcessEnv = process.env): z.infer<typeof readerSchema> {
  return parse(readerSchema, env)
}

export type BackupConfig = z.infer<typeof backupSchema> & {
  /** Where backups go, the second region first. */
  destinations: [BucketConfig, ...BucketConfig[]]
}

/** Parse the backups' environment. Throws ConfigError naming the variables (never their values). */
export function loadBackupConfig(env: NodeJS.ProcessEnv = process.env): BackupConfig {
  const [own, offsite] = BACKUP_BUCKETS
  // A server hands on what is not set as an empty text.
  const hasOffsite = bucketVariables(offsite).some((name) => env[name])
  return {
    ...parse(backupSchema, env),
    destinations: [bucketConfig(own, env), ...(hasOffsite ? [bucketConfig(offsite, env)] : [])],
  }
}

function bucketConfig(prefix: string, env: NodeJS.ProcessEnv): BucketConfig {
  const names = Object.keys(bucketSchema.shape)
  return parse(bucketSchema, Object.fromEntries(names.map((name) => [name, env[`${prefix}${name}`]])), prefix)
}

function parse<T extends z.ZodType>(shape: T, env: NodeJS.ProcessEnv, prefix = ''): z.output<T> {
  const result = shape.safeParse(env)
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => prefix + (issue.path.join('.') || '(root)')))]
    throw new ConfigError(names)
  }
  return result.data
}
