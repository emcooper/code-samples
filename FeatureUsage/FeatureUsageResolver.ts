import {
  Arg,
  Authorized,
  Field,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from 'type-graphql';
import { Service } from 'typedi';
import { User } from '../entity/User';
import { CurrentUser } from '../providers/decorators/current-user';
import { FeatureType, UserType } from '../types/Data';
import { FeatureUsageService } from '../services/FeatureUsageService';

@ObjectType()
class FeatureUsageResponse {
  @Field(() => Number, { nullable: true })
  creditsRemaining?: number;

  @Field(() => Number, { nullable: true })
  creditsTotal?: number;
}

@Service()
@Resolver()
export class FeatureUsageResolver {
  constructor(private readonly featureUsageService: FeatureUsageService) {}

  @Query(() => FeatureUsageResponse)
  @Authorized([UserType.NORMAL_USER, UserType.ADMIN_USER, UserType.BETA_USER])
  async getFeatureUsage(
    @CurrentUser() currentUser: User,
    @Arg('feature', () => FeatureType) feature: FeatureType,
  ): Promise<FeatureUsageResponse> {
    return this.featureUsageService.getFeatureUsage(currentUser.id, feature);
  }

  @Mutation(() => Boolean)
  @Authorized([UserType.NORMAL_USER, UserType.ADMIN_USER, UserType.BETA_USER])
  async trackFeatureUsage(
    @CurrentUser() currentUser: User,
    @Arg('feature', () => FeatureType) feature: FeatureType,
  ): Promise<boolean> {
    return this.featureUsageService.trackFeatureUsage(currentUser.id, feature);
  }
}
