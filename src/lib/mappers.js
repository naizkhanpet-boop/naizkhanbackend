import { PAID_FRAMES } from './constants.js';
import { PLANS } from './plans.js';

/** DB мөрийг API хариу руу хөрвүүлнэ (camelCase) */
export function toListing(row, images) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    category: row.category,
    animal: row.animal,
    title: row.title,
    description: row.description,
    breed: row.breed,
    ageMonths: row.age_months,
    gender: row.gender,
    vaccinated: row.vaccinated,
    hasDocuments: row.has_documents,
    price: row.price,
    district: row.district,
    contactPhone: row.contact_phone,
    frame: row.frame,
    isPaidFrame: PAID_FRAMES.includes(row.frame),
    status: row.status,
    rejectReason: row.reject_reason,
    expiresAt: row.expires_at,
    views: row.views,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sellerName: row.seller_name ?? undefined,
    sellerPhone: row.seller_phone ?? undefined,
    attrs: row.attrs || {},
    subscriptionId: row.subscription_id ?? null,
    deletedAt: row.deleted_at ?? null,
    deletedBy: row.deleted_by ?? null,
    cover: row.cover ?? images?.[0]?.url ?? null,
    images: images ? images.map((i) => ({ url: i.url, publicId: i.public_id })) : undefined
  };
}

export function toPayment(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    listingId: row.listing_id,
    kind: row.kind,
    amount: row.amount,
    breakdown: row.breakdown,
    referenceCode: row.reference_code,
    status: row.status,
    note: row.note,
    plan: row.plan ?? null,
    planLabel: row.plan ? PLANS[row.plan]?.label ?? row.plan : null,
    months: row.months ?? null,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    listingTitle: row.listing_title ?? undefined,
    userName: row.user_name ?? undefined,
    userPhone: row.user_phone ?? undefined
  };
}

export function toSubscription(row) {
  if (!row) return null;
  const plan = PLANS[row.plan];
  return {
    id: row.id,
    userId: row.user_id,
    plan: row.plan,
    planLabel: plan?.label ?? row.plan,
    listingType: plan?.type ?? null,
    quota: plan?.quota ?? 0,
    used: row.used ?? undefined,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    amount: row.amount,
    note: row.note,
    cancelledAt: row.cancelled_at ?? null,
    createdAt: row.created_at
  };
}

export function toLostFound(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    animal: row.animal,
    petName: row.pet_name,
    description: row.description,
    district: row.district,
    locationText: row.location_text,
    lat: row.lat,
    lng: row.lng,
    eventDate: row.event_date,
    contactPhone: row.contact_phone,
    imageUrl: row.image_url,
    status: row.status,
    createdAt: row.created_at,
    userName: row.user_name ?? undefined,
    sightingsCount: row.sightings_count ?? undefined
  };
}