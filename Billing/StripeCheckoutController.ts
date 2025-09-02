import { Request, Response } from 'express';
import { Inject, Service } from 'typedi';
import { BillingClient } from '../external/BillingClient';
import { SessionData } from 'express-session';
import { Session } from 'inspector';
import { User } from '../entity/User';

/**
 * StripeController is a rest api controller for endpoints called by our fe to handle stripe pages.
 */

enum PriceType {
  DEFAULT = 'DEFAULT',
  NinetyNinePromo = '99Promo',
}

interface CheckoutSessionRequest {
  priceType: PriceType;
  userEmail: string;
  successUrl: string;
  cancelUrl: string;
}

interface BillingPortalRequest {
  returnUrl: string;
  userId: string;
}

@Service()
export class StripeCheckoutController {
  constructor(
    @Inject('stripe.billingclient')
    private billingClient: BillingClient,
  ) {}

  public createCheckoutSession = async (
    req: Request<{}, {}, CheckoutSessionRequest>,
    res: Response,
  ) => {
    try {
      const { priceType, userEmail, successUrl, cancelUrl } = req.body;
      const oneTime99ChargePriceId = process.env
        .STRIPE_ONE_TIME_99_CHARGE_PRICE_ID as string;
      const defaultSubscriptionPriceId = process.env
        .STRIPE_DEFAULT_SUBSCRIPTION_PRICE_ID as string;

      // standard subscription line item
      const lineItems = [
        {
          price: defaultSubscriptionPriceId,
          quantity: 1,
        },
      ];

      // Calculate base trial days from promo
      const baseTrialDays = priceType === PriceType.NinetyNinePromo ? 90 : 0;
      if (priceType === PriceType.NinetyNinePromo) {
        lineItems.push({
          price: oneTime99ChargePriceId,
          quantity: 1,
        });
      }

      // Calculate trial period including referral rewards
      const { totalTrialDays, referralMonths, customText } =
        await this.calculateTrialDays(userEmail, baseTrialDays);

      // Create subscription data with metadata
      const subscriptionData = this.createSubscriptionData(
        totalTrialDays,
        referralMonths,
        priceType === PriceType.NinetyNinePromo,
      );

      const session = await this.billingClient.createCheckoutSession({
        line_items: lineItems,
        mode: 'subscription',
        customer_email: userEmail,
        success_url: successUrl,
        cancel_url: cancelUrl,
        allow_promotion_codes: true,
        automatic_tax: { enabled: true },
        subscription_data: subscriptionData,
        custom_text: customText
          ? {
              submit: {
                message: customText,
              },
            }
          : undefined,
      });

      res.json({ url: session.url });
    } catch (err) {
      return res.status(500).json({ count: 0, error: JSON.stringify(err) });
    }
  };

  private async calculateTrialDays(
    userEmail: string,
    baseTrialDays: number,
  ): Promise<{
    totalTrialDays: number;
    referralMonths: number;
    customText?: string;
  }> {
    let referralMonths = 0;
    let customText;

    const user = await User.findOne({ where: { email: userEmail } });
    if (user) {
      const earnedMonths = Math.floor(user.convertedReferrals / 3);
      const unusedMonths = earnedMonths - user.freeMonthsGranted;
      if (unusedMonths > 0) {
        referralMonths = unusedMonths;
        customText = `You've referred ${
          referralMonths * 3
        } users and earned ${referralMonths} free months (${
          referralMonths * 30
        } days) of Zeen!`;
      }
    }

    const totalTrialDays = baseTrialDays + referralMonths * 30;
    return { totalTrialDays, referralMonths, customText };
  }

  private createSubscriptionData(
    totalTrialDays: number,
    referralMonths: number,
    had99Promo: boolean,
  ) {
    return {
      ...(totalTrialDays > 0 ? { trial_period_days: totalTrialDays } : {}),
      metadata: {
        had_99_promo: had99Promo.toString(),
        referral_months: referralMonths,
      },
    };
  }
  public createBillingPortalSession = async (
    req: Request<{}, {}, BillingPortalRequest>,
    res: Response,
  ) => {
    try {
      const { returnUrl, userId } = req.body;
      const user = await User.findOne(userId);

      if (!user || !user.stripeCustomerId)
        return res.status(401).json({ error: 'please login!' });

      const session = await this.billingClient.createBillingPortalSession({
        customer: user.stripeCustomerId,
        return_url: returnUrl,
      });

      res.status(200).json({ url: session.url });
    } catch (err) {
      return res.status(500).json({ count: 0, error: JSON.stringify(err) });
    }
  };
}
