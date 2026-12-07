import { config } from '../config.js';

/**
 * Админд Gmail (эсвэл дурын имэйл) рүү мэдэгдэл илгээнэ — Resend ашиглана (Зуслантай адил).
 * Тохируулаагүй бол зөвхөн console-д хэвлэнэ. Алдаа гарсан ч хэрэглэгчийн хүсэлтийг зогсоохгүй.
 */

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}₮`;

const TYPE = { pet: 'Амьтан', product: 'Бараа', service: 'Үйлчилгээ' };
const ANIMAL = { dog: 'Нохой', cat: 'Муур', bird: 'Шувуу', fish: 'Загас', rodent: 'Мэрэгч', other: 'Бусад' };

export function layout(title, rows, buttonText, buttonUrl) {
  const rowHtml = rows
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 0;color:#7A5440;font-size:14px;width:150px">${esc(k)}</td><td style="padding:6px 0;color:#5A3019;font-size:15px;font-weight:700">${esc(v)}</td></tr>`
    )
    .join('');
  return `<!doctype html><html><body style="margin:0;background:#FBF6EE;font-family:Arial,sans-serif">
  <div style="max-width:520px;margin:0 auto;padding:24px">
    <div style="background:#ffffff;border-radius:20px;padding:24px;border:2px solid #F1E4D2">
      <div style="font-size:13px;font-weight:700;color:#C0504A;letter-spacing:.5px">NAIZKHAN.SHOP · АДМИН</div>
      <h1 style="margin:8px 0 16px;font-size:22px;color:#6B3A1F">${esc(title)}</h1>
      <table style="width:100%;border-collapse:collapse">${rowHtml}</table>
      ${
        buttonUrl
          ? `<a href="${esc(buttonUrl)}" style="display:inline-block;margin-top:20px;background:#C0504A;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px">${esc(buttonText)}</a>`
          : ''
      }
    </div>
  </div></body></html>`;
}

async function sendAdminEmail(subject, html) {
  const { resendApiKey, from, to } = config.notify;
  if (!resendApiKey || !to) {
    console.log(`📧 [мэдэгдэл — имэйл тохируулаагүй] ${subject}`);
    return;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: to.split(',').map((s) => s.trim()), subject, html }),
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) console.error('Resend алдаа:', res.status, await res.text().catch(() => ''));
  } catch (err) {
    console.error('Админ мэдэгдэл илгээж чадсангүй:', err.message);
  }
}

/** Хүлээлгүйгээр ажиллуулна — API хариуг удаашруулахгүй */
const fire = (p) => {
  p.catch(() => {});
};

/** Шинэ зар / бараа / үйлчилгээний хүсэлт */
export function notifyNewListing(listing, user, payment) {
  const subject = `🐾 Шинэ хүсэлт: ${listing.title}${payment ? ` · ${money(payment.amount)}` : ' · Үнэгүй'}`;
  const html = layout(
    'Шинэ хүсэлт ирлээ',
    [
      ['Төрөл', TYPE[listing.type]],
      ['Гарчиг', listing.title],
      ['Хэрэглэгч', `${user.name} · ${user.phone}`],
      ['Дүүрэг', listing.district],
      ['Frame', listing.frame],
      ['Төлөх дүн', payment ? money(payment.amount) : 'Үнэгүй'],
      ['Гүйлгээний утга', payment ? payment.reference_code : null]
    ],
    'Хүсэлтүүд рүү орох',
    `${config.notify.adminUrl}/requests`
  );
  fire(sendAdminEmail(subject, html));
}

/** Идэвхтэй зарыг зассан → дахин шалгах */
export function notifyEditedListing(listing, user) {
  const html = layout(
    'Зар засагдлаа — дахин шалгана уу',
    [
      ['Төрөл', TYPE[listing.type]],
      ['Гарчиг', listing.title],
      ['Хэрэглэгч', `${user.name} · ${user.phone}`]
    ],
    'Хүсэлтүүд рүү орох',
    `${config.notify.adminUrl}/requests`
  );
  fire(sendAdminEmail(`✏️ Засагдсан зар: ${listing.title}`, html));
}

/** Сунгалтын төлбөр */
export function notifyRenewal(listing, user, payment) {
  const html = layout(
    'Сунгалтын төлбөр хүлээгдэж байна',
    [
      ['Гарчиг', listing.title],
      ['Хэрэглэгч', `${user.name} · ${user.phone}`],
      ['Төлөх дүн', money(payment.amount)],
      ['Гүйлгээний утга', payment.reference_code]
    ],
    'Төлбөрүүд рүү орох',
    `${config.notify.adminUrl}/payments`
  );
  fire(sendAdminEmail(`🔁 Сунгалт: ${listing.title} · ${money(payment.amount)} · ${payment.reference_code}`, html));
}

/** Багцын захиалга — гүйлгээний утга нь хэрэглэгчийн утасны дугаар */
export function notifySubscriptionRequest(planLabel, months, user, payment) {
  const html = layout(
    'Багцын захиалга — төлбөр хүлээгдэж байна',
    [
      ['Багц', planLabel],
      ['Хугацаа', `${months} сар`],
      ['Хэрэглэгч', `${user.name} · ${user.phone}`],
      ['Төлөх дүн', money(payment.amount)],
      ['Гүйлгээний утга', user.phone],
      ['Шалгах', 'Банкны хуулгад энэ дугаар, яг энэ дүнгээр орсон эсэхийг шалгаад Төлбөр хэсэгт "Батлах" дарна']
    ],
    'Төлбөрүүд рүү орох',
    `${config.notify.adminUrl}/payments`
  );
  fire(sendAdminEmail(`💼 Багцын захиалга: ${planLabel} · ${months} сар · ${money(payment.amount)} · ${user.phone}`, html));
}

/** Шинэ алга болсон / олдсон зар (шалгалтгүй нийтлэгдсэн — мэдээлэлд) */
export function notifyLostFound(item, user) {
  const html = layout(
    item.kind === 'lost' ? 'Алга болсон зар нийтлэгдлээ' : 'Олдсон амьтны зар нийтлэгдлээ',
    [
      ['Амьтан', ANIMAL[item.animal] || item.animal],
      ['Нэр', item.pet_name],
      ['Байршил', `${item.district}, ${item.location_text}`],
      ['Хэрэглэгч', `${user.name} · ${user.phone}`]
    ],
    'Админ дээр харах',
    `${config.notify.adminUrl}/lost-found`
  );
  fire(sendAdminEmail(`📍 ${item.kind === 'lost' ? 'Алга болсон' : 'Олдсон'}: ${item.pet_name || ANIMAL[item.animal] || item.animal} · ${item.district}`, html));
}