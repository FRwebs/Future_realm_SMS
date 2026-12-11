import { createHash } from "crypto";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import path from "path";

import { describe, expect, it } from "vitest";

import { objectStore, putFile, signature } from "@/lib/integrations/object-store";

describe("offsite storage", () => {
  it("signs a request the way AWS's published PUT example does", () => {
    const body = createHash("sha256").update("Welcome to Amazon S3.").digest("hex");
    const { signed } = signature({
      method: "PUT",
      path: "/test%24file.text",
      headers: { date: "Fri, 24 May 2013 00:00:00 GMT", host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": body, "x-amz-date": "20130524T000000Z", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      payloadHash: body,
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      date: new Date("2013-05-24T00:00:00Z")
    });
    expect(signed).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("is off until a bucket and keys are set", () => {
    expect(objectStore({})).toBeNull();
    expect(objectStore({ S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a" })).toBeNull();
    expect(objectStore({ S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s", S3_REGION: "eu-west-1" })?.endpoint).toBe("https://s3.eu-west-1.amazonaws.com");
  });

  it("uploads the whole file and reports a refusal", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "store-"));
    const file = path.join(folder, "backup.dump");
    await writeFile(file, "the backup");
    let received = "";
    let status = 200;
    const server = createServer((request, response) => {
      request.on("data", (chunk) => (received += String(chunk)));
      request.on("end", () => {
        response.statusCode = status;
        response.end(status === 200 ? "" : "<Error><Message>Access Denied</Message></Error>");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const store = { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, region: "us-east-1", bucket: "keep", accessKeyId: "a", secretAccessKey: "s" };
    const hash = createHash("sha256").update("the backup").digest("hex");
    try {
      await expect(putFile(store, "backups/backup.dump", file, hash)).resolves.toBe("s3://keep/backups/backup.dump");
      expect(received).toBe("the backup");
      status = 403;
      await expect(putFile(store, "backups/backup.dump", file, hash)).rejects.toThrow("Access Denied");
    } finally {
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
