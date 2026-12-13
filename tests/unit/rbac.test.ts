import { Response } from 'express';
import {
  AuthRequest,
  evictRoleCache,
  requireAdmin,
  requireSuperAdmin,
} from '../../src/middleware/auth.middleware';
import { prisma } from '../../src/utils/prisma';
import { ForbiddenError, UnauthorizedError } from '../../src/utils/errors';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
    },
  },
}));

const mockedFindUnique = prisma.user.findUnique as jest.Mock;

describe('RBAC Middleware (requireAdmin / requireSuperAdmin)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    evictRoleCache();
  });

  const runMiddleware = (
    mw: typeof requireAdmin,
    req: Partial<AuthRequest>
  ): Promise<unknown> =>
    new Promise((resolve) => {
      mw(req as AuthRequest, {} as Response, (err?: unknown) => resolve(err));
    });

  it('rejects unauthenticated requests with UnauthorizedError', async () => {
    const err = await runMiddleware(requireAdmin, {});
    expect(err).toBeInstanceOf(UnauthorizedError);
  });

  it('rejects regular users with ForbiddenError on requireAdmin', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'user', isActive: true });
    const req: Partial<AuthRequest> = { user: { id: 'u1', email: 'u1@example.com' } };

    const err = await runMiddleware(requireAdmin, req);
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it('rejects suspended admins with ForbiddenError', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'admin', isActive: false });
    const req: Partial<AuthRequest> = { user: { id: 'a1', email: 'a1@example.com' } };

    const err = await runMiddleware(requireAdmin, req);
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it('allows active admin on requireAdmin and attaches role', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'admin', isActive: true });
    const req: Partial<AuthRequest> = { user: { id: 'a2', email: 'a2@example.com' } };

    const err = await runMiddleware(requireAdmin, req);
    expect(err).toBeUndefined();
    expect(req.user?.role).toBe('admin');
  });

  it('rejects regular admin on requireSuperAdmin', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'admin', isActive: true });
    const req: Partial<AuthRequest> = { user: { id: 'a3', email: 'a3@example.com' } };

    const err = await runMiddleware(requireSuperAdmin, req);
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it('allows active super_admin on requireSuperAdmin', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'super_admin', isActive: true });
    const req: Partial<AuthRequest> = { user: { id: 'sa1', email: 'sa1@example.com' } };

    const err = await runMiddleware(requireSuperAdmin, req);
    expect(err).toBeUndefined();
    expect(req.user?.role).toBe('super_admin');
  });

  it('caches role lookup and respects evictRoleCache', async () => {
    mockedFindUnique.mockResolvedValueOnce({ role: 'admin', isActive: true });
    const req: Partial<AuthRequest> = { user: { id: 'a4', email: 'a4@example.com' } };

    await runMiddleware(requireAdmin, req);
    await runMiddleware(requireAdmin, req);
    expect(mockedFindUnique).toHaveBeenCalledTimes(1);

    evictRoleCache('a4');
    mockedFindUnique.mockResolvedValueOnce({ role: 'user', isActive: true });
    const err = await runMiddleware(requireAdmin, req);
    expect(mockedFindUnique).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(ForbiddenError);
  });
});
