import type { OrderStatus } from './status.ts';

/** 'demo' marks made-up customers from the demo data script. */
export type Platform = 'telegram' | 'miniapp' | 'web' | 'google' | 'demo';
export type Role = 'customer' | 'operator' | 'admin';
export type Lang = 'fa' | 'en';

export interface User {
  id: number;
  platform: Platform;
  platformUserId: string;
  displayName: string | null;
  username: string | null;
  language: Lang;
  role: Role;
  blocked: boolean;
  phone: string | null;
  /** Verified email (website accounts). */
  email: string | null;
}

export interface Category { id: string; nameEn: string; nameFa: string; sort: number }

export interface Product {
  id: number;
  slug: string;
  categoryId: string;
  nameEn: string;
  nameFa: string;
  descriptionEn: string;
  descriptionFa: string;
  merchantHosts: string[];
  source: 'admin' | 'promoted';
  active: boolean;
  /** Pinned by an admin to the first screen. */
  featured: boolean;
  /** Order among pinned products (lower first). */
  sort: number;
  timesOrdered: number;
  /** The brand behind it (Spotify, ChatGPT, ...), if known. */
  brandId: number | null;
}

export interface Brand {
  id: number;
  slug: string;
  nameEn: string;
  nameFa: string;
  /** Brand colour, e.g. #1DB954. */
  color: string;
  /** Path of the .png icon under the website, e.g. "brands/spotify.png"; null when there is none yet. */
  icon: string | null;
  hosts: string[];
}

export interface Variant {
  id: number;
  productId: number;
  labelEn: string;
  labelFa: string;
  amountMinor: number | null;
  currency: string | null;
  active: boolean;
  verified: boolean;
}

export interface Order {
  id: number;
  ref: string;
  userId: number;
  kind: 'custom' | 'catalog';
  status: OrderStatus;
  productId: number | null;
  variantId: number | null;
  title: string;
  planName: string | null;
  link: string | null;
  details: string;
  merchantHost: string | null;
  hasCredentials: boolean;
  itemAmountMinor: number | null;
  itemCurrency: string | null;
  feeMinor: number | null;
  totalMinor: number | null;
  paymentMethodId: string | null;
  payAmountMinor: number | null;
  payCurrency: string | null;
  fxRate: number | null;
  payDeadline: Date | null;
  quoteNote: string | null;
  deliveryNote: string | null;
  rejectReason: string | null;
  promotedProductId: number | null;
  /** Price found automatically from the link or invoice (a suggestion for operators). */
  detected: { amountMinor: number; currency: string; source: string; confidence: string; note: string | null; at: Date } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Attachment {
  id: number;
  orderId: number;
  kind: 'invoice' | 'receipt' | 'delivery';
  platform: Platform;
  fileRef: string;
  text: string | null;
  createdAt: Date;
}

export interface FileInput { platform: Platform; fileRef: string; text?: string | null }

export interface OrderEvent {
  order: Order;
  from: OrderStatus | null;
  to: OrderStatus;
  actor: { type: 'user' | 'operator' | 'system'; userId?: number };
  note?: string | null;
}

export interface OrderMessage {
  id: number;
  orderId: number;
  sender: 'customer' | 'operator';
  userId: number | null;
  text: string;
  createdAt: Date;
}
