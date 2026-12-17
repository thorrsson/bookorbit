import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';

import { registerBadActorProtection } from '../utils/bad-actor-protection.hook';
import { BadActorProtectionService } from './bad-actor-protection.service';

@Injectable()
export class BadActorProtectionInstaller implements OnApplicationBootstrap {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly protection: BadActorProtectionService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.protection.isEnabled()) return;
    const instance = (this.adapterHost.httpAdapter as { getInstance?: () => unknown } | undefined)?.getInstance?.();
    if (!instance || typeof (instance as FastifyInstance).addHook !== 'function') return;
    registerBadActorProtection(instance as FastifyInstance, this.protection);
  }
}
