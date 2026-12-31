import type { Attachment, Brand, Category, Order, OrderMessage, Product, User, Variant } from './types.ts';

type Row = Record<string, any>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const date = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));

export const toUser = (r: Row): User => ({
  id: r.id, platform: r.platform, platformUserId: r.platform_user_id, displayName: r.display_name,
  username: r.username, language: r.language, role: r.role, blocked: r.blocked, phone: r.phone ?? null, email: r.email ?? null,
});

export const toCategory = (r: Row): Category => ({ id: r.id, nameEn: r.name_en, nameFa: r.name_fa, sort: r.sort });

export const toProduct = (r: Row): Product => ({
  id: r.id, slug: r.slug, categoryId: r.category_id, nameEn: r.name_en, nameFa: r.name_fa,
  descriptionEn: r.description_en, descriptionFa: r.description_fa, merchantHosts: r.merchant_hosts ?? [],
  source: r.source, active: r.active, timesOrdered: Number(r.times_ordered),
  featured: !!r.featured, sort: Number(r.sort ?? 0), brandId: r.brand_id ?? null,
});

export const toBrand = (r: Row): Brand => ({
  id: r.id, slug: r.slug, nameEn: r.name_en, nameFa: r.name_fa, color: r.color, icon: r.icon ?? null, hosts: r.hosts ?? [],
});

export const toVariant = (r: Row): Variant => ({
  id: r.id, productId: r.product_id, labelEn: r.label_en, labelFa: r.label_fa,
  amountMinor: num(r.amount_minor), currency: r.currency, active: r.active, verified: !!r.verified_at,
});

export const toOrder = (r: Row): Order => ({
  id: r.id, ref: r.ref, userId: r.user_id, kind: r.kind, status: r.status,
  productId: r.product_id, variantId: r.variant_id, title: r.title, planName: r.plan_name ?? null, link: r.link, details: r.details,
  merchantHost: r.merchant_host, hasCredentials: r.has_credentials,
  itemAmountMinor: num(r.item_amount_minor), itemCurrency: r.item_currency,
  feeMinor: num(r.fee_minor), totalMinor: num(r.total_minor),
  paymentMethodId: r.payment_method_id, payAmountMinor: num(r.pay_amount_minor), payCurrency: r.pay_currency,
  fxRate: num(r.fx_rate), payDeadline: date(r.pay_deadline),
  quoteNote: r.quote_note, deliveryNote: r.delivery_note, rejectReason: r.reject_reason,
  promotedProductId: r.promoted_product_id,
  detected: r.detected_amount_minor !== null && r.detected_amount_minor !== undefined ? {
    amountMinor: Number(r.detected_amount_minor), currency: r.detected_currency, source: r.detected_source,
    confidence: r.detected_confidence, note: r.detected_note, at: new Date(r.detected_at),
  } : null,
  createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
});

export const toAttachment = (r: Row): Attachment => ({
  id: r.id, orderId: r.order_id, kind: r.kind, platform: r.platform, fileRef: r.file_ref, text: r.text, createdAt: new Date(r.created_at),
});

export const toOrderMessage = (r: Row): OrderMessage => ({
  id: r.id, orderId: r.order_id, sender: r.sender, userId: r.user_id, text: r.text, createdAt: new Date(r.created_at),
});
