import { Module } from '@nestjs/common';

import { BadActorProtectionInstaller } from './services/bad-actor-protection.installer';
import { BadActorProtectionService } from './services/bad-actor-protection.service';
import { FileLockService } from './services/file-lock.service';
import { LibraryOperationGate } from './services/library-operation-gate.service';
import { PermissionService } from './services/permission.service';
import { AuthenticationPolicyService } from './services/authentication-policy.service';

@Module({
  providers: [
    PermissionService,
    AuthenticationPolicyService,
    FileLockService,
    LibraryOperationGate,
    BadActorProtectionService,
    BadActorProtectionInstaller,
  ],
  exports: [PermissionService, AuthenticationPolicyService, FileLockService, LibraryOperationGate, BadActorProtectionService],
})
export class CommonModule {}
