const mockFindFirst = jest.fn();
const mockInfo = jest.fn();
const mockError = jest.fn();

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
  },
}));

jest.mock('../../src/utils/logger', () => ({
  __esModule: true,
  default: {
    info: (...args: unknown[]) => mockInfo(...args),
    error: (...args: unknown[]) => mockError(...args),
  },
}));

import { handler } from '../../src/handlers/keepAlive';

describe('keepAlive handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('executes a lightweight read-only user query and returns ok', async () => {
    mockFindFirst.mockResolvedValueOnce({ id: 'user-1' });

    const result = await handler();

    expect(mockFindFirst).toHaveBeenCalledTimes(1);
    expect(mockFindFirst).toHaveBeenCalledWith({ select: { id: true } });
    expect(result.status).toBe('ok');
    expect(typeof result.timestamp).toBe('string');
    expect(typeof result.durationMs).toBe('number');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(mockInfo).toHaveBeenCalledWith('Supabase keep-alive query succeeded', result);
    expect(mockError).not.toHaveBeenCalled();
  });

  it('succeeds even when the users table is empty', async () => {
    mockFindFirst.mockResolvedValueOnce(null);

    const result = await handler();

    expect(result.status).toBe('ok');
    expect(mockInfo).toHaveBeenCalledTimes(1);
  });

  it('logs and rethrows when the database query fails', async () => {
    mockFindFirst.mockRejectedValueOnce(new Error('Connection refused'));

    await expect(handler()).rejects.toThrow('Connection refused');
    expect(mockError).toHaveBeenCalledWith(
      'Supabase keep-alive query failed',
      expect.objectContaining({
        error: 'Connection refused',
      })
    );
  });
});
