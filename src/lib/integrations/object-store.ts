import { createHash, createHmac } from "crypto";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { request as httpRequest } from "http";
import { request as httpsRequest } from "https";

/**
 * Sends a file to S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces) with one signed PUT, so a
 * backup can be kept somewhere other than the machine it was taken from. Nothing is sent until the bucket and keys are set.
 */
export type ObjectStore = { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };

export function objectStore(env: Record<string, string | undefined> = process.env): ObjectStore | null {
  const { S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  const region = env.S3_REGION || "us-east-1";
  return { endpoint: (env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`).replace(/\/$/, ""), region, bucket, accessKeyId, secretAccessKey };
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();

/** AWS Signature Version 4. `path` is already URI-encoded; `headers` are every header that will be signed, host included. */
export function signature(input: { method: string; path: string; headers: Record<string, string>; payloadHash: string; region: string; accessKeyId: string; secretAccessKey: string; date: Date }) {
  const stamp = input.date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const names = Object.keys(input.headers).map((name) => name.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value.trim()]));
  const signedHeaders = names.join(";");
  const canonical = [input.method, input.path, "", ...names.map((name) => `${name}:${lower[name]}`), "", signedHeaders, input.payloadHash].join("\n");
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "s3"), "aws4_request");
  const signed = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha(canonical)].join("\n")).digest("hex");
  return { signed, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signed}` };
}

/** Uploads the file and returns its `s3://bucket/key` address. `payloadHash` is the file's SHA-256 in hex. */
export async function putFile(store: ObjectStore, key: string, file: string, payloadHash: string, date = new Date()): Promise<string> {
  const url = new URL(`${store.endpoint}/${store.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`);
  const headers: Record<string, string> = { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": date.toISOString().replace(/[-:]|\.\d{3}/g, "") };
  const { authorization } = signature({ method: "PUT", path: url.pathname, headers, payloadHash, region: store.region, accessKeyId: store.accessKeyId, secretAccessKey: store.secretAccessKey, date });
  const size = (await stat(file)).size;
  await new Promise<void>((resolve, reject) => {
    const send = url.protocol === "http:" ? httpRequest : httpsRequest;
    const request = send(url, { method: "PUT", headers: { ...headers, authorization, "content-length": String(size) }, timeout: 10 * 60_000 }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += String(chunk).slice(0, 500)));
      response.on("end", () => (response.statusCode && response.statusCode < 300 ? resolve() : reject(new Error(`The storage service refused the upload (${response.statusCode}): ${/<Message>([^<]*)<\/Message>/.exec(body)?.[1] ?? "no reason given"}`))));
    });
    request.on("timeout", () => request.destroy(new Error("The upload to storage timed out.")));
    request.on("error", reject);
    createReadStream(file).on("error", reject).pipe(request);
  });
  return `s3://${store.bucket}/${key}`;
}
