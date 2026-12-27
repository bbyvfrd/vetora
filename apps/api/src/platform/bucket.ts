import { AwsClient } from 'aws4fetch'
import type { BucketSettings } from './config.js'

/** One bucket of an S3 compatible storage: how a request to it is addressed and signed. */
export function openBucket({ endpoint, region, bucket, accessKeyId, secretAccessKey }: BucketSettings) {
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3', retries: 0 })
  const base = `${endpoint.replace(/\/$/, '')}/${bucket}`
  return { name: `${new URL(endpoint).host}/${bucket}`, client, at: (key: string) => new URL(`${base}/${key}`) }
}

export type Bucket = ReturnType<typeof openBucket>
