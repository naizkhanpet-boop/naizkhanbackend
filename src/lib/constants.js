export const FREE_FRAMES = ['paw', 'heart', 'cloud', 'ears', 'flower'];
export const PAID_FRAMES = ['gold', 'stars', 'rainbow', 'hearts', 'vip'];
export const ALL_FRAMES = [...FREE_FRAMES, ...PAID_FRAMES];

export const LISTING_TYPES = ['pet', 'product', 'service'];

export const CATEGORIES = {
  pet: ['sale', 'adopt'],
  product: ['food', 'toy', 'bed', 'wear', 'care', 'aqua', 'other'],
  service: ['vet', 'groom', 'hotel', 'train', 'walk', 'other']
};

export const ANIMALS = ['dog', 'cat', 'bird', 'fish', 'rodent', 'other'];

export const DISTRICTS = [
  'Баянзүрх',
  'Баянгол',
  'Сүхбаатар',
  'Чингэлтэй',
  'Хан-Уул',
  'Сонгинохайрхан',
  'Налайх',
  'Багануур',
  'Багахангай',
  'Орон нутаг'
];

export const LISTING_STATUSES = ['pending_review', 'active', 'expired', 'rejected', 'sold'];

// Монгол гар утасны дугаар: 8 оронтой, 6-9-өөр эхэлнэ
export const PHONE_REGEX = /^[6-9]\d{7}$/;

// Нэг зарт хамгийн ихдээ 5 зураг
export const MAX_IMAGES = 5;
