import { Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  getOptionsToken,
  getStorageToken,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { JwtUser } from '../types.js';

/**
 * Rate limits per person, not per address: a signed-in user (guests included) is
 * counted by their account, anyone else by their IP. Many students can share one
 * IP (school Wi-Fi, mobile carriers), so counting them by IP would block a class.
 * Only a token this server signed counts, so a made-up token can't buy a new allowance.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  constructor(
    @Inject(getOptionsToken()) options: ThrottlerModuleOptions,
    @Inject(getStorageToken()) storage: ThrottlerStorage,
    reflector: Reflector,
    private jwt: JwtService,
  ) {
    super(options, storage, reflector);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const header: unknown = req.headers?.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      try {
        const { sub } = await this.jwt.verifyAsync<JwtUser>(header.slice(7));
        if (sub) return `user:${sub}`;
      } catch {
        // Expired or forged: count by IP like anyone else
      }
    }
    return `ip:${req.ip}`;
  }
}
