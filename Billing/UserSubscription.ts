import {
  BaseEntity,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './User';

export enum SubscriptionStatus {
  ACTIVE = 'ACTIVE',
  CANCELLATION_PENDING = 'CANCELLATION_PENDING',
  CANCELLED = 'CANCELLED',
  PAYMENT_FAILURE = 'PAYMENT_FAILURE',
  INCOMPLETE = 'INCOMPLETE',
}

@Entity('UserSubscriptions')
export class UserSubscription extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => User, (user) => user.subscriptions)
  user!: User;

  @Column()
  userId!: string;

  @Column({
    type: 'enum',
    enum: SubscriptionStatus,
  })
  status!: SubscriptionStatus;

  @Column({ type: 'text' })
  stripeSubscriptionId!: string;

  @Column({ type: 'timestamp with time zone' })
  accessExpirationDate!: Date;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt!: Date;

  @UpdateDateColumn({
    type: 'timestamp with time zone',
    nullable: true,
    default: null,
  })
  updatedAt?: Date;

  @DeleteDateColumn({
    type: 'timestamp with time zone',
    nullable: true,
    default: null,
  })
  deletedAt?: Date;
}
