import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthConfiguration } from './auth.config.js';
import { AuthController } from './auth.controller.js';
import { GoogleOAuthClient } from './auth.google.client.js';
import { SessionAuthGuard } from './auth.guard.js';
import { AuthPersistence } from './auth.persistence.js';
import { AuthService } from './auth.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [AuthController],
  providers: [
    {
      provide: AuthConfiguration,
      useFactory: () => new AuthConfiguration(),
    },
    {
      provide: GoogleOAuthClient,
      useFactory: () => new GoogleOAuthClient(),
    },
    {
      provide: AuthPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new AuthPersistence(prisma),
    },
    {
      provide: AuthService,
      inject: [AuthConfiguration, GoogleOAuthClient, AuthPersistence],
      useFactory: (
        config: AuthConfiguration,
        googleClient: GoogleOAuthClient,
        persistence: AuthPersistence,
      ) => new AuthService(config, googleClient, persistence),
    },
    SessionAuthGuard,
  ],
  exports: [AuthConfiguration, AuthService, SessionAuthGuard],
})
export class AuthModule {}
