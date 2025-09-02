# Billing System Code Samples

This repository contains code samples from a subscription billing system implementation. These files showcase the core logic and architecture of the project but are **not runnable** as they have been extracted from a larger codebase and lack necessary dependencies.

## Project Context

This project was the company's first implementation of a subscription and billing service, featuring:

### High-Level Requirements

- **Subscription billing system** with paid and free tier support
- **Free tier credit system** for paid features (e.g., 5 credits/month or 2 credits/lifetime)
- **Referral program** with dual incentives for both referrer and referee
- **Various discount mechanisms** for existing users (e.g., 99¢ for first 3 months, lifetime free for super users)

### Code Structure

- **`Billing/`** - Core billing functionality including Stripe integration and subscription management
  - `BillingClient.ts` - Stripe API client wrapper
  - `StripeWebhookController.ts` - Webhook handling for Stripe events
  - `UserSubscription.ts` - Subscription data model
  - `StripeCheckoutController.ts` - Controller for Stripe checkout sessions

- **`FeatureUsage/`** - Credit system and feature usage tracking
  - `FeatureUsageEntity.ts` - Data model for tracking feature usage
  - `FeatureUsageResolver.ts` - GraphQL resolver for feature usage queries
  - `FeatureUsageService.ts` - Service layer for managing feature credits and usage


### High Level Project Architecture

![alt text](image.png)



## Important Notes

⚠️ **These code samples are for demonstration purposes only and are not executable.** They have been extracted from a larger TypeScript/Node.js application and are missing:

- External dependencies and imports
- Database configurations
- Environment variables
- Supporting utility functions
- Complete type definitions

The samples are provided to illustrate the architectural patterns, business logic, and implementation approach used in the billing system.