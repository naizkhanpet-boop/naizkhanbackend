-- Naizkhan.love schema (PostgreSQL 15+ / Neon)
-- Дахин ажиллуулахад аюулгүй (IF NOT EXISTS)

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  phone         text NOT NULL UNIQUE,
  is_blocked    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- Хуучин SMS OTP хүснэгт (одоо ашиглагдахгүй, cron цэвэрлэдэг тул үлдээв)
CREATE TABLE IF NOT EXISTS otp_codes (
  phone      text PRIMARY KEY,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admins (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name          text NOT NULL DEFAULT 'Super admin',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS listings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          text NOT NULL CHECK (type IN ('pet', 'product', 'service')),
  category      text NOT NULL,
  animal        text,
  title         text NOT NULL,
  description   text NOT NULL DEFAULT '',
  breed         text,
  age_months    int CHECK (age_months IS NULL OR age_months >= 0),
  gender        text CHECK (gender IS NULL OR gender IN ('male', 'female')),
  vaccinated    boolean NOT NULL DEFAULT false,
  has_documents boolean NOT NULL DEFAULT false,
  price         int CHECK (price IS NULL OR price >= 0),
  district      text NOT NULL,
  contact_phone text NOT NULL,
  frame         text NOT NULL DEFAULT 'paw',
  -- pending_review: админ шалгаж байна (шинэ зар, эсвэл идэвхтэй зарыг зассан)
  status        text NOT NULL DEFAULT 'pending_review'
                CHECK (status IN ('pending_review', 'pending_payment', 'active', 'expired', 'rejected', 'sold')),
  reject_reason text,
  expires_at    timestamptz,
  views         int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listings_public_idx ON listings (status, type, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_user_idx ON listings (user_id);

CREATE TABLE IF NOT EXISTS listing_images (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  url        text NOT NULL,
  public_id  text NOT NULL,
  sort       int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS listing_images_listing_idx ON listing_images (listing_id, sort);

-- Хэрэглэгчийн upload хийсэн бүх зураг. used=false хэвээр 24 цаг болвол cron устгана.
CREATE TABLE IF NOT EXISTS uploads (
  public_id  text PRIMARY KEY,
  url        text NOT NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  used       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lost_found (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('lost', 'found')),
  animal          text NOT NULL,
  pet_name        text,
  description     text NOT NULL DEFAULT '',
  district        text NOT NULL,
  location_text   text NOT NULL DEFAULT '',
  lat             double precision,
  lng             double precision,
  event_date      date NOT NULL,
  contact_phone   text NOT NULL,
  image_url       text,
  image_public_id text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved', 'hidden')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lost_found_public_idx ON lost_found (status, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS lost_found_sightings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lost_found_id uuid NOT NULL REFERENCES lost_found(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  message       text NOT NULL,
  phone         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id     uuid REFERENCES listings(id) ON DELETE SET NULL,
  kind           text NOT NULL CHECK (kind IN ('new', 'renew')),
  amount         int NOT NULL CHECK (amount >= 0),
  breakdown      jsonb NOT NULL DEFAULT '[]'::jsonb,
  reference_code text NOT NULL UNIQUE,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  note           text,
  confirmed_by   uuid REFERENCES admins(id) ON DELETE SET NULL,
  confirmed_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_status_idx ON payments (status, created_at DESC);

-- Хуучин DB-д шинэ төлөв нэмэх (дахин ажиллуулахад аюулгүй)
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_status_check;
ALTER TABLE listings ADD CONSTRAINT listings_status_check
  CHECK (status IN ('pending_review', 'pending_payment', 'active', 'expired', 'rejected', 'sold'));
ALTER TABLE listings ALTER COLUMN status SET DEFAULT 'pending_review';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
UPDATE listings SET status = 'pending_review' WHERE status = 'pending_payment';

-- Бараа/үйлчилгээний нэмэлт талбар (байдал, хүргэлт, ажлын цаг, хаяг...)
ALTER TABLE listings ADD COLUMN IF NOT EXISTS attrs jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Soft delete: устгасан мөрийг хадгална, нийтэд харагдахгүй. Админ сэргээж чадна.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS deleted_by text;
ALTER TABLE lost_found ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS listings_alive_idx ON listings (status, type, created_at DESC) WHERE deleted_at IS NULL;

-- PIN нэвтрэлт (SMS-гүй): утас + 4 оронтой PIN. 5 удаа буруу бол 15 минут түгжинэ.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_attempts int NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until timestamptz;