import { sanitizeForLog } from '../../src/middleware/error.middleware';
import { extractBearerToken } from '../../src/middleware/auth.middleware';
import { mapSupabaseAuthError } from '../../src/services/auth.service';
import {
    signUpSchema,
    signInSchema,
    refreshTokenSchema,
    updateProfileSchema,
} from '../../src/validators/auth.validators';

describe('Auth Security Hardening', () => {
    describe('sanitizeForLog', () => {
        it('redacts sensitive fields recursively without mutating non-sensitive fields', () => {
            const payload = {
                email: 'user@example.com',
                password: 'SuperSecretPassword123!',
                refresh_token: 'rt_live_secret',
                nested: {
                    access_token: 'jwt_secret',
                    code: 'oauth_code_123',
                    safe: 'keep-me',
                },
            };

            const sanitized = sanitizeForLog(payload) as Record<string, any>;

            expect(sanitized.email).toBe('user@example.com');
            expect(sanitized.password).toBe('[REDACTED]');
            expect(sanitized.refresh_token).toBe('[REDACTED]');
            expect(sanitized.nested.access_token).toBe('[REDACTED]');
            expect(sanitized.nested.code).toBe('[REDACTED]');
            expect(sanitized.nested.safe).toBe('keep-me');
        });
    });

    describe('extractBearerToken', () => {
        it('extracts valid Bearer tokens and rejects missing or empty ones', () => {
            expect(extractBearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
            expect(extractBearerToken('Bearer   abc.def.ghi  ')).toBe('abc.def.ghi');
            expect(extractBearerToken('Bearer ')).toBeNull();
            expect(extractBearerToken('Basic xyz')).toBeNull();
            expect(extractBearerToken(undefined)).toBeNull();
        });
    });

    describe('mapSupabaseAuthError', () => {
        it('maps invalid login credentials to 401 Unauthorized', () => {
            const err = mapSupabaseAuthError(new Error('Invalid login credentials'));
            expect(err.statusCode).toBe(401);
        });

        it('maps already registered user to 409 Conflict', () => {
            const err = mapSupabaseAuthError(new Error('User already registered'));
            expect(err.statusCode).toBe(409);
        });

        it('maps rate limit errors to 429', () => {
            const rateErr = Object.assign(new Error('Email rate limit exceeded'), { status: 429 });
            const err = mapSupabaseAuthError(rateErr);
            expect(err.statusCode).toBe(429);
        });

        it('maps generic 400 Supabase auth errors to 400 BadRequest', () => {
            const badErr = Object.assign(new Error('Password should be at least 8 characters'), {
                status: 400,
            });
            const err = mapSupabaseAuthError(badErr);
            expect(err.statusCode).toBe(400);
        });
    });

    describe('Auth & Profile Joi Validators', () => {
        it('rejects mass assignment of privileged user fields on updateProfileSchema', () => {
            const { error } = updateProfileSchema.validate({
                fullName: 'Jane Doe',
                subscriptionTier: 'pro',
                isActive: true,
                stripeCustomerId: 'cus_fake',
            });
            expect(error).toBeDefined();
        });

        it('accepts valid profile updates on updateProfileSchema', () => {
            const { error } = updateProfileSchema.validate({
                fullName: 'Jane Doe',
                avatarUrl: 'https://example.com/avatar.png',
            });
            expect(error).toBeUndefined();
        });

        it('enforces password max length on signUpSchema and signInSchema', () => {
            const longPassword = 'a'.repeat(129);
            expect(
                signUpSchema.validate({
                    email: 'a@b.com',
                    password: longPassword,
                    fullName: 'Jane Doe',
                }).error
            ).toBeDefined();
            expect(
                signInSchema.validate({
                    email: 'a@b.com',
                    password: longPassword,
                }).error
            ).toBeDefined();
        });

        it('requires refresh_token on refreshTokenSchema', () => {
            expect(refreshTokenSchema.validate({}).error).toBeDefined();
            expect(refreshTokenSchema.validate({ refresh_token: 'valid-token' }).error).toBeUndefined();
        });
    });
});
