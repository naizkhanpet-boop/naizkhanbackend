import { config } from '../config.js';

/**
 * OTP код илгээх.
 *
 * OTP_DEV_MODE=true үед SMS илгээхгүй, зөвхөн console-д хэвлэнэ.
 *
 * Production: Монголын SMS провайдерууд (Unitel, Mobicom, Skytel, эсвэл
 * агрегатор) өөр өөр API-тай. Доорх fetch-ийг өөрийн провайдерийн
 * баримт бичгийн дагуу засаарай (URL, header, body-ийн талбарын нэр).
 */
export async function sendOtpSms(phone, code) {
  const text = `Naizkhan.love баталгаажуулах код: ${code}. 5 минутын дотор оруулна уу.`;

  if (config.otpDevMode) {
    console.log(`📱 [DEV OTP] ${phone}: ${code}`);
    return;
  }

  if (!config.sms.apiUrl) {
    throw Object.assign(new Error('SMS үйлчилгээ тохируулаагүй байна'), { status: 503 });
  }

  const res = await fetch(config.sms.apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.sms.apiKey}`
    },
    body: JSON.stringify({ to: phone, from: config.sms.sender, text })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('SMS илгээхэд алдаа:', res.status, body);
    throw Object.assign(new Error('SMS илгээж чадсангүй. Дахин оролдоно уу.'), { status: 502 });
  }
}
