import { Request, Response } from 'express';
import Stripe from 'stripe';
import { Inject, Service } from 'typedi';
import { User } from '../entity/User';
import {
  SubscriptionStatus,
  UserSubscription,
} from '../entity/UserSubscription';
import { BillingClient } from '../external/BillingClient';
import {
  NewsletterClient,
  NewsletterSubscriptionStatus,
} from '../external/NewsletterClient';
import { FeatureFlagClient, FeatureFlags } from '../external/FeatureFlagClient';
import { EventType } from '../external/Tracking';
import { EventClass } from '../external/mq/classes/event';

@Service()
export class StripeWebhookController {
  constructor(
    @Inject('stripe.billingclient')
    private billingClient: BillingClient,
    @Inject('beehiiv.newsletterclient')
    private readonly newsletterClient: NewsletterClient,
    @Inject('launchDarklyClient')
    private readonly featureFlagClient: FeatureFlagClient,
    private readonly event: EventClass,
  ) {}

  async handleWebhook(req: Request, res: Response): Promise<Response> {
    const sig = req.headers['stripe-signature'];

    try {
      const event = this.billingClient.verifyWebhookSignature(req.body, sig);

      switch (event.type) {
        case 'customer.created':
          await this.handleCustomerCreated(event);
          break;
        case 'customer.subscription.created':
          await this.handleSubscriptionCreated(event);
          break;
        case 'customer.subscription.updated':
          await this.handleSubscriptionUpdated(event);
          break;
        case 'customer.subscription.deleted':
          await this.handleSubscriptionDeleted(event);
          break;
        case 'invoice.created':
          await this.handleInvoiceCreated(event);
          break;
        case 'invoice.paid':
          await this.handleInvoicePaid(event);
          break;
        case 'invoice.payment_failed':
          await this.handleInvoicePaymentFailed(event);
          break;
        default:
          console.log(`Unhandled event type ${event.type}`);
      }

      // Return a response to acknowledge receipt of the event
      return res.json({ received: true });
    } catch (err: any) {
      console.error('Stripe webhook error:', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  }

  private async handleCustomerCreated(event: Stripe.Event) {
    const customer = event.data.object as Stripe.Customer;

    // Find the user by email and update their stripeCustomerId
    const user = await User.findOne({
      where: { email: customer.email },
    });
    if (!user) {
      throw new Error(`User not found for email ${customer.email}`);
    }

    user.stripeCustomerId = customer.id;
    await User.save(user);
  }

  private async handleSubscriptionCreated(event: Stripe.Event) {
    const subscription = event.data.object as Stripe.Subscription;
    await this.createOrUpdateSubscription(subscription.id);
  }

  private async handleSubscriptionUpdated(event: Stripe.Event) {
    const subscription = event.data.object as Stripe.Subscription;
    await this.createOrUpdateSubscription(subscription.id);
  }

  private async handleSubscriptionDeleted(event: Stripe.Event) {
    const subscription = event.data.object as Stripe.Subscription;
    const userSubscription = await UserSubscription.findOne({
      where: { stripeSubscriptionId: subscription.id },
      withDeleted: true, // using withDeleted in case the user has already deleted their account
    });
    if (!userSubscription) {
      throw new Error(
        `Subscription not found for subscription ID ${subscription.id}`,
      );
    }

    userSubscription.status = SubscriptionStatus.CANCELLED;
    await UserSubscription.save(userSubscription);

    // Queue the cancellation event
    const has99CentsPromo = subscription.metadata?.had_99_promo === 'true';
    this.event.queue(EventType.CancelledPremium, {
      userId: userSubscription.userId,
      has99CentsPromo: has99CentsPromo,
    });
  }

  /**
   * When an invoice is created, check if the user has earned any free months
   * from referrals and apply the coupon if they have.
   */
  private async handleInvoiceCreated(event: Stripe.Event) {
    const invoice = event.data.object as Stripe.Invoice;

    // Only process if this is a subscription invoice with an amount
    if (!invoice.subscription || invoice.amount_due === 0) {
      return;
    }

    // Get the subscription to check if this is the first invoice
    const subscription = await this.billingClient.getSubscription(
      invoice.subscription as string,
    );

    // Skip if this is the first invoice (created within 1 minute of subscription start)
    // because the first invoice creation and the payment happen simultaneously
    const invoiceCreated = invoice.created;
    const subscriptionStart = subscription.start_date;
    if (Math.abs(invoiceCreated - subscriptionStart) < 60) {
      return;
    }

    // Get the customer to find the user
    const customer = await this.billingClient.getCustomer(
      invoice.customer as string,
    );
    const user = await this.findOrUpdateUserFromStripeCustomer(customer);

    this.checkForAndApplyCoupons(user, invoice);
  }

  private async handleInvoicePaid(event: Stripe.Event) {
    const invoice = event.data.object as Stripe.Invoice;

    // Only process if this invoice is for a subscription
    if (!invoice.subscription) {
      return;
    }

    const userSubscription = await this.createOrUpdateSubscription(
      invoice.subscription as string,
    );
    // if new subscription, handle referral rewards
    // determine if new from timesamp - if it has been 72 hours from createdAt
    const isNew =
      new Date().getTime() - userSubscription.createdAt.getTime() <
      72 * 60 * 60 * 1000;
    if (isNew) {
      const user = await User.findOneOrFail(userSubscription.userId);
      await this.handleNewSubscription(user, invoice);
    }
  }

  private async handleInvoicePaymentFailed(event: Stripe.Event) {
    const invoice = event.data.object as Stripe.Invoice;

    // Only process if this invoice is for a subscription
    if (!invoice.subscription) {
      return;
    }

    await this.createOrUpdateSubscription(invoice.subscription as string);
  }

  /**
   * Get the expiration date - calculated as the customer
   * has paid through + 3 days grace period
   */
  getExpirationDate(stripeDate: number): Date {
    return new Date(stripeDate * 1000 + 3 * 24 * 60 * 60 * 1000);
  }

  /**
   * Get the subscription status based on the state of the Stripe subscription.
   *
   * We have a simplified status model in our database, so we need to map the
   * Stripe statuses to our model, based on the following logic:
   * - If the stripe status is 'canceled', the status is 'CANCELLED'
   * - If the stripe subscription has a cancel_at_period_end and cancel_at,
   * the status is 'CANCELLATION_PENDING'
   * - If stripe subscription status is incomplete/incomplete_expired,
   * the status is 'INCOMPLETE'
   * - If the stripe subscription status is 'past_due', 'unpaid', or 'paused',
   * the status is 'PAYMENT_FAILURE'
   * - Otherwise, the status is 'ACTIVE'
   */
  getSubscriptionStatus(subscription: Stripe.Subscription): SubscriptionStatus {
    if (subscription.status === 'canceled') {
      return SubscriptionStatus.CANCELLED;
    } else if (subscription.cancel_at_period_end && subscription.cancel_at) {
      return SubscriptionStatus.CANCELLATION_PENDING;
    } else if (
      subscription.status === 'incomplete' ||
      subscription.status === 'incomplete_expired'
    ) {
      return SubscriptionStatus.INCOMPLETE;
    } else if (
      subscription.status === 'past_due' ||
      subscription.status === 'unpaid' ||
      subscription.status === 'paused'
    ) {
      return SubscriptionStatus.PAYMENT_FAILURE;
    } else {
      return SubscriptionStatus.ACTIVE;
    }
  }

  /**
   * Locate user by Stripe customer ID or email, and update their customer ID
   * if needed.
   */
  private async findOrUpdateUserFromStripeCustomer(
    customer: Stripe.Customer,
  ): Promise<User> {
    const user = await User.findOne({
      where: { stripeCustomerId: customer.id },
    });
    if (user) {
      return user;
    }
    const userByEmail = await User.findOne({
      where: { email: customer.email },
    });
    if (userByEmail) {
      userByEmail.stripeCustomerId = customer.id;
      return User.save(userByEmail);
    }
    throw new Error(
      `User not found for customer ${customer.id} with email ${customer.email}`,
    );
  }

  /**
   * Update subscription status and expiration date
   */
  private async updateExistingSubscription(
    userSubscription: UserSubscription,
    stripeSubscription: Stripe.Subscription,
  ): Promise<UserSubscription> {
    userSubscription.status = this.getSubscriptionStatus(stripeSubscription);
    userSubscription.accessExpirationDate = this.getExpirationDate(
      stripeSubscription.cancel_at || stripeSubscription.current_period_end,
    );
    return UserSubscription.save(userSubscription);
  }

  /**
   * Create a new subscription entry
   */
  private async createNewSubscription(
    userId: string,
    stripeSubscription: Stripe.Subscription,
  ): Promise<UserSubscription> {
    const userSubscription = UserSubscription.create({
      userId,
      status: this.getSubscriptionStatus(stripeSubscription),
      stripeSubscriptionId: stripeSubscription.id,
      accessExpirationDate: this.getExpirationDate(
        stripeSubscription.cancel_at || stripeSubscription.current_period_end,
      ),
    });

    // catch collisions since there may be race conditions
    try {
      return await UserSubscription.save(userSubscription);
    } catch (err: any) {
      if (err.code === '23505') {
        // find sub in db
        const userSubscription = await UserSubscription.findOneOrFail({
          where: { stripeSubscriptionId: stripeSubscription.id },
        });
        return this.updateExistingSubscription(
          userSubscription,
          stripeSubscription,
        );
      }
      throw new Error(`Error saving subscription: ${err.message}`);
    }
  }

  /**
   * Creates or updates a subscription based on Stripe data.
   */
  private async createOrUpdateSubscription(
    stripeSubscriptionId: string,
  ): Promise<UserSubscription> {
    const subscription = await this.billingClient.getSubscription(
      stripeSubscriptionId,
    );

    const existingSubscription = await UserSubscription.findOne({
      where: { stripeSubscriptionId },
      withDeleted: true,
    });

    if (existingSubscription) {
      return this.updateExistingSubscription(
        existingSubscription,
        subscription,
      );
    }

    const customer = await this.billingClient.getCustomer(
      subscription.customer as string,
    );
    const user = await this.findOrUpdateUserFromStripeCustomer(customer);

    return this.createNewSubscription(user.id, subscription);
  }

  private async checkForAndApplyCoupons(
    user: User,
    invoice: Stripe.Invoice,
  ): Promise<void> {
    // Check if the user has any unused free months
    const earnedMonths = Math.floor(user.convertedReferrals / 3);
    const unusedMonths = earnedMonths - user.freeMonthsGranted;

    // If they have earned but unused months, apply the coupon to the invoice
    if (unusedMonths > 0) {
      await this.billingClient.applyCouponToInvoice(
        invoice.id,
        process.env.STRIPE_1_MONTH_FREE_COUPON_ID || '',
      );

      // Increment their free months granted
      user.freeMonthsGranted += 1;
      await User.save(user);
    }
  }

  /**
   * Triggers actions when a new subscription is successfully created:
   * - Process any free months granted during checkout from referrals.
   * - Check for referral rewards when a new subscription is created.
   * - Update the user's subscription status in Beehiiv based on the amount paid.
   * - data events
   *
   */
  private async handleNewSubscription(user: User, invoice: Stripe.Invoice) {
    const subscription = await this.billingClient.getSubscription(
      invoice.subscription as string,
    );
    // Queue the subscription event
    const had99Promo = subscription.metadata?.had_99_promo === 'true';
    this.event.queue(EventType.SubscribedToPremium, {
      userId: user.id,
      has99CentsPromo: had99Promo,
    });

    await this.processFreeMonthsGranted(user, subscription);
    await this.checkForReferralCredits(user);
    await this.updateBeehiivSubscriptionStatus(user, subscription);
  }

  /**
   * Process any free months granted during checkout from referrals.
   */
  private async processFreeMonthsGranted(
    user: User,
    subscription: Stripe.Subscription,
  ) {
    if (subscription.metadata) {
      const referralMonths =
        parseInt(subscription.metadata.referral_months) || 0;
      if (referralMonths > 0) {
        user.freeMonthsGranted += referralMonths;
        return User.save(user);
      }
    }
    return user;
  }

  /**
   * Checks for referral rewards when a new subscription is created.
   * If user was referred & subscribed within 30 days of sign up:
   * - Increment referrer's convertedReferrals count
   */
  private async checkForReferralCredits(newSubscriber: User): Promise<void> {
    // Skip if user wasn't referred
    if (!newSubscriber.referrerId) {
      return;
    }

    // Check if user subscribed within 30 days of signup
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    if (newSubscriber.createdAt > thirtyDaysAgo) {
      // Find the referrer
      const referrer = await User.findOne({
        where: { id: newSubscriber.referrerId },
        relations: ['subscriptions'],
      });

      if (!referrer) {
        return;
      }

      // Increment converted referrals
      referrer.convertedReferrals += 1;

      // Save the referrer changes
      await User.save(referrer);
    }
  }

  /**
   * Update the user's subscription status in Beehiiv based on the amount paid.
   *
   * If the user had the 99 cents promo, set the status to premium_99_cents.
   *
   * Otherwise, set the status to premium_regular. This may capture people who have
   * not paid anything in their first payment. either because they earned free months
   * already or because they have a lifetime free promo code. We have decided not to
   * have separate paths for these cases and just have them all get the regular
   *  premium email confirmation.
   */
  private async updateBeehiivSubscriptionStatus(
    user: User,
    subscrption: Stripe.Subscription,
  ) {
    // we're not sending users to beehiiv until the subscriptions launch
    // so they don't get the drip prematurely
    const isSubscriptionsOn =
      await this.featureFlagClient.getBooleanFeatureFlag(
        FeatureFlags.PREMIUM_FEATURE_GATING_ON,
        user.id,
      );
    if (!isSubscriptionsOn) {
      return;
    }
    // update based on subscription metadata
    const had99Promo = subscrption.metadata?.had_99_promo === 'true';
    const status = had99Promo
      ? NewsletterSubscriptionStatus.premium_99_cents
      : NewsletterSubscriptionStatus.premium_regular; // default to regular
    await this.newsletterClient.updateSubscriptionStatus(user.email, status);
  }
}
