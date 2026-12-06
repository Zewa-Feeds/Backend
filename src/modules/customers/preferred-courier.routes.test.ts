/**
 * Ops must be able to save a customer's preferred courier.
 *
 * The first version mounted this route below the customers router's
 * Admin-only `customers.view` gate, so Ops got a 403 in production while the
 * service tests passed. This mounts the real router to catch that.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { PrismaClient, Role } from '@prisma/client';
import { testActor } from '@/test/fixtures';
import { customersRouter } from './customers.routes';
import { errorHandler } from '@/middleware/errorHandler';
import { permissionsFor } from '@/rbac/permissions';

const prisma = new PrismaClient();
const EMAIL = 'zzcourier-route@zewafeeds.test';
let role: Role = Role.OPS_MANAGER;
let staffId = '';
let customerId = '';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as express.Request & { id: string }).id = 'test-request';
  req.user = { id: staffId, email: 'staff@example.test', name: 'Staff', role, permissions: permissionsFor(role) };
  next();
});
app.use('/customers', customersRouter);
app.use(errorHandler);

let server: Server;
const url = (p: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${p}`;
const save = (value: string | null) =>
  fetch(url(`/customers/${customerId}/preferred-courier`), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ preferredCourier: value }),
  });

beforeAll(async () => {
  await prisma.customer.deleteMany({ where: { email: EMAIL } });
  staffId = await testActor(prisma);
  customerId = (await prisma.customer.create({ data: { email: EMAIL, firstName: 'C', lastName: 'R' } })).id;
  server = app.listen(0);
});

afterAll(async () => {
  server?.close();
  await prisma.customer.deleteMany({ where: { email: EMAIL } });
  await prisma.$disconnect();
});

describe('PATCH /customers/:id/preferred-courier', () => {
  it('lets an Ops Manager save it', async () => {
    role = Role.OPS_MANAGER;
    const res = await save('Delhivery');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { preferredCourier: string } }).data.preferredCourier).toBe('Delhivery');
  });

  it('lets an Admin save it', async () => {
    role = Role.ADMIN;
    expect((await save('India Post')).status).toBe(200);
  });

  it('refuses a Content Editor', async () => {
    role = Role.CONTENT_EDITOR;
    expect((await save('DTDC')).status).toBe(403);
  });

  it('still keeps the rest of the customers module Admin-only', async () => {
    role = Role.OPS_MANAGER;
    expect((await fetch(url(`/customers/${customerId}`))).status).toBe(403);
  });
});
