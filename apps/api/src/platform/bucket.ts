import { AwsClient } from 'aws4fetch'
import type { BucketConfig } from './config.js'

/** One bucket of an S3 compatible storage: how a request to it is addressed and signed. */
export function openBucket(config: BucketConfig) {
  const client = new AwsClient({
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    region: config.S3_REGION,
    service: 's3',
    retries: 0,
  })
  const base = `${config.S3_ENDPOINT.replace(/\/$/, '')}/${config.S3_BUCKET}`
  return { name: config.S3_BUCKET, client, at: (key: string) => new URL(`${base}/${key}`) }
}

export type Bucket = ReturnType<typeof openBucket>
