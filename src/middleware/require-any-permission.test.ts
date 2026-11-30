/**
 * `requireAnyPermission` — guards a route shared by roles with different
 * permissions. The upload signer is the live case: an Ops Manager reaches it
 * through `products.edit`, a Content Editor through `articles.create`.
 *
 * Regression: the signer was gated on `articles.create` alone, so an Ops Manager
 * could edit a product but got a 403 uploading its images or videos.
 */
import { describe, it, expect, vi } from 'vitest';
import { Role } from '@prisma/client';
import type { Request, Response, NextFunction } from 'express';
import { requireAnyPermission } from './auth';

function run(role: Role | undefined, perms: Parameters<typeof requireAnyPermission>) {
  const req = { user: role ? { id: 'u1', role } : undefined, originalUrl: '/uploads/signature' } as unknown as Request;
  const next = vi.fn() as unknown as NextFunction;
  requireAnyPermission(...perms)(req, {} as Response, next);
  return (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
}

describe('requireAnyPermission (upload signer guard)', () => {
  const guard = ['products.edit', 'articles.create'] as Parameters<typeof requireAnyPermission>;

  it('lets an Ops Manager through on products.edit (the bug it fixes)', () => {
    expect(run(Role.OPS_MANAGER, guard)).toBeUndefined();
  });

  it('lets a Content Editor through on articles.create', () => {
    expect(run(Role.CONTENT_EDITOR, guard)).toBeUndefined();
  });

  it('lets an Admin through', () => {
    expect(run(Role.ADMIN, guard)).toBeUndefined();
  });

  it('rejects a user holding none of the listed permissions', () => {
    // No role holds only `orders.refund` without the others; use a guard no role
    // can satisfy to prove the deny path forwards a 403.
    const err = run(Role.CONTENT_EDITOR, ['orders.refund'] as Parameters<typeof requireAnyPermission>);
    expect(err).toBeInstanceOf(Error);
    expect((err as { status?: number }).status).toBe(403);
  });

  it('rejects an unauthenticated request with 401', () => {
    const err = run(undefined, guard);
    expect((err as { status?: number }).status).toBe(401);
  });
});
