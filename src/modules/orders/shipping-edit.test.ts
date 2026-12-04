/**
 * Editing tracking after dispatch, and the customer's preferred courier.
 *
 * Tracking stays editable while an order is SHIPPED and locks once it is
 * delivered or cancelled. The preferred courier is set on the customer and read
 * back through the order, which is where ops see it while accepting/shipping.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient, OrderStatus, PaymentMethod } from '@prisma/client';
import * as ordersService from './orders.service';
import * as customersService from '@/modules/customers/customers.service';
import { testActor, testCtx } from '@/test/fixtures';

const prisma = new PrismaClient();
const TAG = 'zzship';
let ctx: ReturnType<typeof testCtx>;
let customerId = '';
let seq = 0;

async function sweep() {
  await prisma.order.deleteMany({ where: { email: { startsWith: TAG } } });
  await prisma.customer.deleteMany({ where: { email: { startsWith: TAG } } });
}

async function makeOrder(status: OrderStatus) {
  seq += 1;
  const orderNo = `99ZFO${Date.now().toString().slice(-6)}${seq}`;
  await prisma.order.create({
    data: {
      orderNo,
      email: `${TAG}-c@zewafeeds.test`,
      phone: '9999999999',
      customerId,
      status,
      paymentMethod: PaymentMethod.COD,
      subtotalPaise: 10000,
      totalPaise: 10000,
      shippingAddress: { name: 'Test', line1: 'x', city: 'y', state: 'z', pincode: '400001' },
      carrier: 'DTDC',
      trackingNumber: 'OLD123',
      trackingUrl: 'https://example.com/old',
    },
  });
  return orderNo;
}

beforeAll(async () => {
  await sweep();
  ctx = testCtx(await testActor(prisma));
  const c = await prisma.customer.create({
    data: { email: `${TAG}-c@zewafeeds.test`, firstName: 'Ship', lastName: 'Test' },
  });
  customerId = c.id;
});

afterAll(async () => {
  await sweep();
  await prisma.$disconnect();
});

describe('updateShipping', () => {
  it('edits carrier, number and link on a shipped order', async () => {
    const orderNo = await makeOrder(OrderStatus.SHIPPED);
    const out = await ordersService.updateShipping(
      orderNo,
      { carrier: 'Delhivery', trackingNumber: 'NEW456', trackingUrl: 'https://example.com/new' },
      ctx,
    );
    expect(out.fulfilment).toMatchObject({
      carrier: 'Delhivery',
      trackingNumber: 'NEW456',
      trackingUrl: 'https://example.com/new',
    });
    expect(out.canEditShipping).toBe(true);
  });

  it('clears the link when it is blanked', async () => {
    const orderNo = await makeOrder(OrderStatus.SHIPPED);
    const out = await ordersService.updateShipping(
      orderNo,
      { carrier: 'DTDC', trackingNumber: 'OLD123', trackingUrl: '' },
      ctx,
    );
    expect(out.fulfilment.trackingUrl).toBeNull();
  });

  it('rejects a non-http link and a missing tracking number', async () => {
    const orderNo = await makeOrder(OrderStatus.SHIPPED);
    await expect(
      ordersService.updateShipping(
        orderNo,
        { carrier: 'DTDC', trackingNumber: '', trackingUrl: 'javascript:alert(1)' },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 422 });
  });

  it.each([OrderStatus.DELIVERED, OrderStatus.CANCELLED, OrderStatus.PROCESSING])(
    'refuses once the order is %s',
    async (status) => {
      const orderNo = await makeOrder(status);
      await expect(
        ordersService.updateShipping(orderNo, { carrier: 'X', trackingNumber: 'Y' }, ctx),
      ).rejects.toMatchObject({ status: 409 });
      const row = await prisma.order.findUniqueOrThrow({ where: { orderNo } });
      expect(row.trackingNumber).toBe('OLD123');
    },
  );
});

describe('preferred courier', () => {
  it('is saved on the customer and shown on their orders', async () => {
    await customersService.setPreferredCourier(customerId, '  India Post ', ctx);
    const orderNo = await makeOrder(OrderStatus.PENDING);
    const order = await ordersService.byOrderNo(orderNo);
    expect(order.preferredCourier).toBe('India Post');
    const profile = await customersService.byId(customerId);
    expect(profile.preferredCourier).toBe('India Post');
  });

  it('clears with null or an empty string', async () => {
    await customersService.setPreferredCourier(customerId, 'DTDC', ctx);
    expect((await customersService.setPreferredCourier(customerId, '', ctx)).preferredCourier).toBeNull();
    expect((await customersService.byId(customerId)).preferredCourier).toBeNull();
  });
});
