import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';
import { getAllowedFrontendOrigins } from './auth/auth.config.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const expressApp = app.getHttpAdapter().getInstance() as {
    set?: (key: string, value: unknown) => void;
    disable?: (key: string) => void;
    use?: (fn: (req: Request, res: Response, next: NextFunction) => void) => void;
  };

  if (typeof expressApp.disable === 'function') {
    expressApp.disable('x-powered-by');
  }

  if (
    typeof expressApp.set === 'function' &&
    (process.env['NODE_ENV'] === 'production' || process.env['TRUST_PROXY'] === 'true')
  ) {
    expressApp.set('trust proxy', 1);
  }

  if (typeof expressApp.use === 'function') {
    expressApp.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.setHeader('X-Frame-Options', 'DENY');
      next();
    });
  }

  const allowedOrigins = getAllowedFrontendOrigins();
  app.enableCors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001, '0.0.0.0');
}
await bootstrap();
