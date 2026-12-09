import { INestApplication, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter, type NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import compression from "compression";
import cookieParser from "cookie-parser";
import express, { Express } from "express";

import { env } from "../../../src/lib/utils/env";
import { AppModule } from "../app.module";
import { ApiExceptionFilter } from "../common/api-exception.filter";
import { apiUsageMiddleware } from "../common/api-usage.middleware";
import { CtxStampInterceptor } from "../common/ctx-stamp.interceptor";
import { dateFormatContext } from "../common/date-format";
import { requestOrigin } from "../common/request-origin";
import { enrichOpenApiDocument } from "../common/openapi-docs";
import { SecretStripInterceptor } from "../common/secret-strip.interceptor";

function buildAllowedOrigins() {
  const origins = new Set<string>([
    env.APP_URL,
    "http://127.0.0.1:3000",
    "http://localhost:3000",
  ]);

  const vercelPreviewUrl = process.env.VERCEL_URL?.trim();
  if (vercelPreviewUrl) {
    origins.add(`https://${vercelPreviewUrl.replace(/^https?:\/\//, "")}`);
  }

  const vercelProductionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProductionUrl) {
    origins.add(`https://${vercelProductionUrl.replace(/^https?:\/\//, "")}`);
  }

  return Array.from(origins);
}

async function configureNestApp(app: INestApplication) {
  app.enableCors({
    origin: buildAllowedOrigins(),
    credentials: true,
  });
  // JSON compresses to a fifth of its size, and a page's permissions alone are ~19 KB. Vercel compresses what it serves itself, so it is left
  // to; anywhere else (Render, Docker) the API does it. Server-sent streams are left alone so they are not held back to fill a buffer.
  if (process.env.VERCEL !== "1") {
    app.use(
      compression({
        threshold: 1024,
        filter: (request, response) => (String(response.getHeader("Content-Type") ?? "").includes("text/event-stream") ? false : compression.filter(request, response)),
      }),
    );
  }
  // A family attaches a document (a scan or a photo, up to about 1.5 MB) in the same JSON request as its description, so the default 100 KB is too small.
  (app as NestExpressApplication).useBodyParser("json", { limit: "3mb" });
  app.use(cookieParser());
  // Answers carry children's records, so no browser or proxy may keep a copy: a shared office computer must hold nothing after sign-out.
  // A route that means to be cached sets its own header afterwards.
  app.use("/api", (_request: express.Request, response: express.Response, next: express.NextFunction) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  app.use("/api", apiUsageMiddleware);
  app.use(dateFormatContext);
  app.use(requestOrigin);
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalInterceptors(new CtxStampInterceptor(), new SecretStripInterceptor());

  const config = new DocumentBuilder()
    .setTitle("FutureRealm SMS API")
    .setDescription(
      [
        "Backend API for the FutureRealm multi-tenant School Management System.",
        "",
        "OpenAPI is generated from the Nest controllers and enriched with SMS-specific developer notes, response envelopes, auth requirements, filter/query usage, and practical Nigerian school examples.",
      ].join("\n"),
    )
    .setVersion("1.0.0")
    .addCookieAuth(
      "fr_session",
      {
        type: "apiKey",
        in: "cookie",
        name: "fr_session",
        description:
          "HTTP-only session cookie set by /api/v1/auth/login. Browser clients should send requests with credentials included.",
      },
      "fr_session",
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  enrichOpenApiDocument(document);
  SwaggerModule.setup("api/docs", app, document, {
    jsonDocumentUrl: "api/docs-json",
  });
}

export async function createNestHttpApp() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
  });
  await configureNestApp(app);
  return app;
}

export async function createNestVercelServer(): Promise<Express> {
  const server = express();
  const app = await NestFactory.create(AppModule, new ExpressAdapter(server), {
    rawBody: true,
  });
  await configureNestApp(app);
  await app.init();
  return server;
}
