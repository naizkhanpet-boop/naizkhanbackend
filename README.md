# naizkhan-backend

Express + PostgreSQL (Neon) + Cloudinary API.

```bash
cp .env.example .env
npm install
npm run migrate
npm run dev
```

## Бүтэц

```
sql/schema.sql          — бүх хүснэгт (IF NOT EXISTS, дахин ажиллуулахад аюулгүй)
src/index.js            — сервер асаах + migration + cron
src/app.js              — Express app, route-ууд
src/config.js           — орчны хувьсагч
src/db.js               — pg Pool, tx()
src/migrate.js          — schema + анхны тохиргоо + super admin
src/jobs/cron.js        — хугацаа дуусгах (30 мин тутам), ашиглагдаагүй зураг устгах (өдөр бүр 03:15)
src/lib/                — constants, settings (үнэ), sms, cloudinary, mappers, http helpers
src/middleware/auth.js  — requireUser, optionalUser, requireAdmin (JWT)
src/routes/             — auth, uploads, listings, lostFound, meta, admin
```

## API

| Method | Path | Эрх | Тайлбар |
|---|---|---|---|
| POST | `/api/auth/request-otp` | — | `{phone}` → SMS код |
| POST | `/api/auth/verify-otp` | — | `{phone, code, name?}` → `{token, user}` |
| GET/PATCH | `/api/auth/me` | user | Профайл |
| POST | `/api/auth/admin/login` | — | `{email, password}` |
| GET | `/api/meta` | — | Үнэ, frame, ангилал, дүүрэг, банк |
| POST | `/api/uploads` | user | multipart `image` → `{url, publicId}` |
| GET | `/api/listings` | — | `type, category, animal, district, minPrice, maxPrice, vaccinated, documents, q, sort, page` |
| GET | `/api/listings/featured` | — | Онцлох (төлбөртэй frame эхэнд) |
| GET | `/api/listings/mine` | user | Миний зарууд + хүлээгдэж буй төлбөр |
| GET | `/api/listings/:id` | — / эзэн | Дэлгэрэнгүй |
| POST | `/api/listings` | user | Зар үүсгэх (`images` = publicId-ууд) |
| PATCH | `/api/listings/:id` | эзэн | Засах |
| POST | `/api/listings/:id/renew` | эзэн | Сунгах → төлбөр |
| POST | `/api/listings/:id/sold` | эзэн | Зарагдсан |
| DELETE | `/api/listings/:id` | эзэн | Устгах |
| GET | `/api/lost-found` | — | `kind, animal, district, page` |
| GET | `/api/lost-found/mine` | user | |
| POST | `/api/lost-found` | user | Үнэгүй, шууд нийтлэгдэнэ |
| POST | `/api/lost-found/:id/sightings` | — | "Би харсан" |
| GET | `/api/lost-found/:id/sightings` | эзэн | |
| POST | `/api/lost-found/:id/resolve` | эзэн | Олдсон |
| GET | `/api/payments/mine` | user | |
| * | `/api/admin/*` | admin | stats, payments (confirm/reject), listings, users (block), lost-found, settings, password |

## Админ мэдэгдэл

`src/lib/notify.js` — Resend-ээр Gmail рүү имэйл. Шинэ хүсэлт, засагдсан зар, сунгалт, алга болсон зар ирэхэд илгээнэ.
API хариуг хүлээлгэдэггүй, имэйл явахгүй байсан ч хэрэглэгчийн хүсэлт амжилттай болно (алдааг console-д бичнэ).
`RESEND_API_KEY` хоосон бол зөвхөн console-д хэвлэнэ.

## SMS

`src/lib/sms.js`-ийн `fetch`-ийг өөрийн провайдерийн API-д тааруулна. `OTP_DEV_MODE=true` үед SMS явуулахгүй.
