import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';

/** The Google account fields we use, taken from a verified ID token. */
export interface GoogleProfile {
  sub: string;
  email?: string;
  emailVerified: boolean;
  givenName?: string;
  familyName?: string;
  name?: string;
  picture?: string;
}

/**
 * Checks Google Identity Services ID tokens (signature, expiry, issuer, audience).
 * Google sign-in is off when GOOGLE_CLIENT_ID is not set.
 */
@Injectable()
export class GoogleVerifier {
  readonly clientId: string | null;
  private client: OAuth2Client | null;

  constructor(config: ConfigService) {
    this.clientId = config.get<string>('GOOGLE_CLIENT_ID')?.trim() || null;
    this.client = this.clientId ? new OAuth2Client(this.clientId) : null;
  }

  async verify(idToken: string): Promise<GoogleProfile> {
    if (!this.client || !this.clientId) {
      throw new UnauthorizedException('Google sign-in is not available');
    }
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: this.clientId });
      const p = ticket.getPayload();
      if (!p?.sub) throw new Error('Token has no subject');
      return {
        sub: p.sub,
        email: p.email,
        emailVerified: p.email_verified === true,
        givenName: p.given_name,
        familyName: p.family_name,
        name: p.name,
        picture: p.picture,
      };
    } catch {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
  }
}
