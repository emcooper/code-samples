import Stripe from 'stripe';
import { Service } from 'typedi';

export interface BillingClient {
  verifyWebhookSignature(
    payload: string | Buffer,
    signature: string | string[] | undefined,
  ): Stripe.Event;
  getCustomer(customerId: string): Promise<Stripe.Customer>;
  cancelSubscription(subscriptionId: string): Promise<Stripe.Subscription>;
  getSubscription(subscriptionId: string): Promise<Stripe.Subscription>;
  updateSubscription(
    subscriptionId: string,
    params: Stripe.SubscriptionUpdateParams,
  ): Promise<Stripe.Subscription>;
  listActiveSubscriptions(
    params?: Stripe.SubscriptionListParams,
  ): Promise<Stripe.ApiList<Stripe.Subscription>>;
  applyCouponToInvoice(
    invoiceId: string,
    couponId: string,
  ): Promise<Stripe.Invoice>;
  createPromoCode(couponId: string): Promise<Stripe.PromotionCode>;
  createCheckoutSession(
    sessionOptions: Stripe.Checkout.SessionCreateParams,
  ): Promise<Stripe.Checkout.Session>;
  createBillingPortalSession(
    sessionOptions: Stripe.BillingPortal.SessionCreateParams,
  ): Promise<Stripe.BillingPortal.Session>;
}

@Service({ id: 'stripe.billingclient' })
export class StripeClient implements BillingClient {
  private client: Stripe;

  constructor() {
    this.client = new Stripe(process.env.STRIPE_SECRET_KEY || '', {
      typescript: true,
    });
  }

  verifyWebhookSignature(
    payload: string | Buffer,
    signature: string | string[] | undefined,
  ): Stripe.Event {
    return this.client.webhooks.constructEvent(
      payload,
      signature || '',
      process.env.STRIPE_WEBHOOK_SECRET || '',
    );
  }

  async getCustomer(customerId: string): Promise<Stripe.Customer> {
    return this.client.customers.retrieve(
      customerId,
    ) as Promise<Stripe.Customer>;
  }

  async cancelSubscription(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.client.subscriptions.cancel(subscriptionId);
  }

  async getSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return this.client.subscriptions.retrieve(subscriptionId);
  }

  async createCheckoutSession(
    sessionOptions: Stripe.Checkout.SessionCreateParams,
  ): Promise<Stripe.Checkout.Session> {
    return this.client.checkout.sessions.create(sessionOptions);
  }

  async createBillingPortalSession(
    sessionOptions: Stripe.BillingPortal.SessionCreateParams,
  ): Promise<Stripe.BillingPortal.Session> {
    return this.client.billingPortal.sessions.create(sessionOptions);
  }

  async applyCouponToInvoice(
    invoiceId: string,
    couponId: string,
  ): Promise<Stripe.Invoice> {
    return this.client.invoices.update(invoiceId, {
      discounts: [{ coupon: couponId }],
    });
  }

  async createPromoCode(couponId: string): Promise<Stripe.PromotionCode> {
    return this.client.promotionCodes.create({
      coupon: couponId,
      max_redemptions: 1,
    });
  }

  async updateSubscription(
    subscriptionId: string,
    params: Stripe.SubscriptionUpdateParams,
  ): Promise<Stripe.Subscription> {
    return this.client.subscriptions.update(subscriptionId, params);
  }

  async listActiveSubscriptions(
    params?: Stripe.SubscriptionListParams,
  ): Promise<Stripe.ApiList<Stripe.Subscription>> {
    return this.client.subscriptions.list({
      status: 'active',
      limit: 100,
      ...params,
    });
  }
}

export class NoOpBillingClient implements BillingClient {
  createPromoCode(couponId: string): Promise<Stripe.PromotionCode> {
    throw new Error('Not implemented');
  }
  createCheckoutSession(
    sessionOptions: Stripe.Checkout.SessionCreateParams,
  ): Promise<Stripe.Checkout.Session> {
    throw new Error('Method not implemented.');
  }
  createBillingPortalSession(
    sessionOptions: Stripe.BillingPortal.SessionCreateParams,
  ): Promise<Stripe.BillingPortal.Session> {
    throw new Error('Method not implemented.');
  }
  verifyWebhookSignature(): Stripe.Event {
    throw new Error('Not implemented');
  }

  async getCustomer(): Promise<Stripe.Customer> {
    throw new Error('Not implemented');
  }

  async cancelSubscription(): Promise<Stripe.Subscription> {
    throw new Error('Not implemented');
  }

  async getSubscription(): Promise<Stripe.Subscription> {
    throw new Error('Not implemented');
  }

  async updateSubscription(): Promise<Stripe.Subscription> {
    throw new Error('Not implemented');
  }

  async listActiveSubscriptions(): Promise<
    Stripe.ApiList<Stripe.Subscription>
  > {
    throw new Error('Not implemented');
  }

  async applyCouponToInvoice(): Promise<Stripe.Invoice> {
    throw new Error('Not implemented');
  }
}
