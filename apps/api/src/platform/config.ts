import { z } from 'zod'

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
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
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

/** An S3 compatible bucket of its own and a key to it. */
const bucketSchema = <P extends string>(prefix: P) =>
  z.object({
    [`${prefix}_S3_ENDPOINT`]: z.url(),
    [`${prefix}_S3_REGION`]: z.string().min(1),
    [`${prefix}_S3_BUCKET`]: z.string().min(1),
    [`${prefix}_S3_ACCESS_KEY_ID`]: z.string().min(1),
    [`${prefix}_S3_SECRET_ACCESS_KEY`]: z.string().min(1),
  } as Record<`${P}_S3_${'ENDPOINT' | 'REGION' | 'BUCKET' | 'ACCESS_KEY_ID' | 'SECRET_ACCESS_KEY'}`, z.ZodString>)

/**
 * What the backup process, `restore` and `key-events` read (ADR 0023), and the running API never does. The second
 * provider's five are set together or not at all; a server hands an unset one on as an empty text.
 */
const backupSchema = z.object({
  /** vetora_backup on a direct connection: reads everything, writes nothing. */
  DATABASE_URL_BACKUP: z.string().min(1),
  /** The public key backups are encrypted to (`age-keygen`); the private one is the operator's and on no server. */
  BACKUP_RECIPIENT: z.string().startsWith('age1'),
  ...bucketSchema('BACKUP').shape,
})
const offsiteSchema = bucketSchema('OFFSITE')

/** Every variable the API and its commands read; `deploy-secrets.test.ts` checks each is named wherever a server needs it. */
export const configVariables = [
  ...Object.keys(schema.shape),
  ...Object.keys(migratorSchema.shape),
  ...Object.keys(backupSchema.shape),
  ...Object.keys(offsiteSchema.shape),
]

/** Parse the command's environment. Throws ConfigError naming the variable (never its value). */
export function loadMigratorConfig(env: NodeJS.ProcessEnv = process.env): MigratorConfig {
  return parse(migratorSchema, env)
}

/** A bucket's address and the key to it. */
export type BucketSettings = {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

export type BackupConfig = {
  databaseUrl: string
  recipient: string
  /** Where backups go: the bucket in the second region, and the second provider's once there is one. */
  destinations: [BucketSettings, ...BucketSettings[]]
}

/** Parse the backups' environment. Throws ConfigError naming the variables (never their values). */
export function loadBackupConfig(env: NodeJS.ProcessEnv = process.env): BackupConfig {
  const own = parse(backupSchema, env)
  const offsiteNames = Object.keys(offsiteSchema.shape)
  const offsite = offsiteNames.some((name) => env[name]) ? [parse(offsiteSchema, env)] : []
  return {
    databaseUrl: own.DATABASE_URL_BACKUP,
    recipient: own.BACKUP_RECIPIENT,
    destinations: [bucketSettings('BACKUP_', own), ...offsite.map((values) => bucketSettings('OFFSITE_', values))],
  }
}

/** The bucket patients' files and issued documents are in, as the API's own configuration names it. */
export const filesBucket = (config: Config = loadConfig()): BucketSettings => bucketSettings('', config)

/** The five variables of a bucket, whichever prefix they carry. */
function bucketSettings<P extends string>(
  prefix: P,
  values: Record<`${P}S3_${'ENDPOINT' | 'REGION' | 'BUCKET' | 'ACCESS_KEY_ID' | 'SECRET_ACCESS_KEY'}`, string>,
): BucketSettings {
  return {
    endpoint: values[`${prefix}S3_ENDPOINT`],
    region: values[`${prefix}S3_REGION`],
    bucket: values[`${prefix}S3_BUCKET`],
    accessKeyId: values[`${prefix}S3_ACCESS_KEY_ID`],
    secretAccessKey: values[`${prefix}S3_SECRET_ACCESS_KEY`],
  }
}

function parse<T extends z.ZodType>(shape: T, env: NodeJS.ProcessEnv): z.output<T> {
  const result = shape.safeParse(env)
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.') || '(root)'))]
    throw new ConfigError(names)
  }
  return result.data
}
