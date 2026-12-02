import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  it('does not remove existing roles when a requested role is missing from the database', async () => {
    const user = {
      id: 'user-1',
      name: 'Existing User',
      isActive: true,
      roles: [{ role: { key: 'EDITOR' } }],
    };
    const transaction = {
      role: { findMany: vi.fn().mockResolvedValue([]) },
      adminUser: { update: vi.fn() },
      userRole: { deleteMany: vi.fn(), createMany: vi.fn() },
    };
    const prisma = {
      adminUser: { findUnique: vi.fn().mockResolvedValue(user) },
      $transaction: vi.fn(async (run: (tx: typeof transaction) => Promise<unknown>) => run(transaction)),
    };
    const service = new UsersService(prisma as never, {} as never, {} as never, {} as never, {} as never);

    await expect(
      service.update(
        user.id,
        { roles: ['CLIENT_MANAGER'] },
        { id: 'admin-1', name: 'Admin' } as never,
        { ip: '127.0.0.1', userAgent: 'vitest' },
      ),
    ).rejects.toThrow(BadRequestException);

    expect(transaction.adminUser.update).not.toHaveBeenCalled();
    expect(transaction.userRole.deleteMany).not.toHaveBeenCalled();
  });
});
