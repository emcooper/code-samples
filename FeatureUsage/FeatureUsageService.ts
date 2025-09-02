import { Inject, Service } from 'typedi';
import { MoreThanOrEqual } from 'typeorm';
import { FeatureUsage } from '../entity/FeatureUsage';
import { FeatureFlagClient, FeatureFlags } from '../external/FeatureFlagClient';
import { FeatureType } from '../types/Data';
import {
  createGraphQLError,
  ErrorCodes,
} from '../providers/helpers/GraphQLError';
import { UserService } from './user.service';

const REMOVE_BACKGROUND_CREDITS = 5;
const SHOPMY_IMPORT_CREDITS = 2;
const VIDEO_EXPORT_CREDITS = 2;
const SUBSTACK_CAPTION_EXPORT_CREDITS = 2;

@Service()
export class FeatureUsageService {
  constructor(
    private readonly userService: UserService,
    @Inject('launchDarklyClient')
    private readonly featureFlagClient: FeatureFlagClient,
  ) {}

  /**
   * The limits for each feature for users on the free tier.
   *
   * Remove background is a monthly limit, while the others are lifetime limits.
   */
  private getFeatureLimit(feature: FeatureType): number {
    switch (feature) {
      case FeatureType.REMOVE_BG:
        return REMOVE_BACKGROUND_CREDITS;
      case FeatureType.SHOPMY_IMPORT:
        return SHOPMY_IMPORT_CREDITS;
      case FeatureType.VIDEO_EXPORT:
        return VIDEO_EXPORT_CREDITS;
      case FeatureType.SUBSTACK_CAPTION_EXPORT:
        return SUBSTACK_CAPTION_EXPORT_CREDITS;
      default:
        return 0;
    }
  }

  private isMonthlyFeature(feature: FeatureType): boolean {
    return feature === FeatureType.REMOVE_BG;
  }

  async getFeatureUsage(
    userId: string,
    feature: FeatureType,
  ): Promise<{
    creditsRemaining?: number;
    creditsTotal?: number;
  }> {
    // For premium users, return undefined for both fields
    const hasPremiumAccess = await this.userService.hasPremiumAccess(userId);
    if (hasPremiumAccess) {
      return {
        creditsRemaining: undefined,
        creditsTotal: undefined,
      };
    }

    const creditsTotal = this.getFeatureLimit(feature);

    const usageQuery = FeatureUsage.createQueryBuilder('featureUsage')
      .where({ userId: userId })
      .andWhere({ feature: feature });

    // Add date restriction only for monthly features
    if (this.isMonthlyFeature(feature)) {
      const startOfUTCMonth = new Date();
      startOfUTCMonth.setUTCDate(1);
      startOfUTCMonth.setUTCHours(0, 0, 0, 0);
      usageQuery.andWhere({ createdAt: MoreThanOrEqual(startOfUTCMonth) });
    }

    const usageCount = await usageQuery.getCount();

    return {
      creditsRemaining: Math.max(0, creditsTotal - usageCount),
      creditsTotal: creditsTotal,
    };
  }

  async trackFeatureUsage(
    userId: string,
    feature: FeatureType,
  ): Promise<boolean> {
    // Check if feature gating is enabled
    const isFeatureGatingEnabled =
      await this.featureFlagClient.getBooleanFeatureFlag(
        FeatureFlags.PREMIUM_FEATURE_GATING_ON,
        userId,
      );

    // If feature gating is not enabled, allow usage without tracking
    if (!isFeatureGatingEnabled) {
      return false;
    }

    // check if user has premium access
    const hasPremiumAccess = await this.userService.hasPremiumAccess(userId);
    if (hasPremiumAccess) {
      return false;
    }

    // Check for recent usage within last 5 seconds - to prevent edge cases
    // where the FE might send multiple requests
    const fiveSecondsAgo = new Date(Date.now() - 5000);
    const recentUsage = await FeatureUsage.createQueryBuilder('featureUsage')
      .where({
        userId: userId,
        feature: feature,
        createdAt: MoreThanOrEqual(fiveSecondsAgo),
      })
      .getOne();

    if (recentUsage) {
      return false;
    }

    // No recent usage found, create new record
    const featureUsage = FeatureUsage.create({
      userId: userId,
      feature: feature,
      updatedAt: new Date(), // setting updatedAt for shopmy batch upload deduplication
    });

    await featureUsage.save();
    return true;
  }

  /**
   * Track usage of the shopmy import feature.
   *
   * Deduplicates requests within 60 seconds to account for batch upload flow
   * (ie each batch upload, no matter how many items, should only count as one usage).
   */
  async trackShopmyImportUsage(userId: string): Promise<boolean> {
    const sixtySecondsAgo = new Date(Date.now() - 60000);
    const recentUsage = await FeatureUsage.createQueryBuilder('featureUsage')
      .where({
        userId: userId,
        feature: FeatureType.SHOPMY_IMPORT,
        updatedAt: MoreThanOrEqual(sixtySecondsAgo),
      })
      .orderBy('featureUsage.updatedAt', 'DESC')
      .getOne();
    if (recentUsage) {
      // update timestamp to allow for further deduplication as the batch upload flow continues
      recentUsage.updatedAt = new Date();
      await recentUsage.save();
      return false;
    }
    return this.trackFeatureUsage(userId, FeatureType.SHOPMY_IMPORT);
  }

  async hasCreditsRemaining(
    userId: string,
    feature: FeatureType,
  ): Promise<boolean> {
    const { creditsRemaining } = await this.getFeatureUsage(userId, feature);
    return creditsRemaining !== undefined && creditsRemaining > 0;
  }

  /**
   * Check if the user has credits remaining for a feature, and throw an error if not.
   * */
  async checkCredits(userId: string, feature: FeatureType): Promise<void> {
    const hasPremiumAccess = await this.userService.hasPremiumAccess(userId);
    if (hasPremiumAccess) {
      return;
    }
    const hasCredits = await this.hasCreditsRemaining(userId, feature);
    if (!hasCredits) {
      throw createGraphQLError(
        `No credits remaining for ${feature} for user ${userId}`,
        ErrorCodes.NO_CREDITS_REMAINING,
      );
    }
  }
}
