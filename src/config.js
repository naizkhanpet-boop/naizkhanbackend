import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Орчны хувьсагч дутуу байна: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  adminJwtSecret: required('ADMIN_JWT_SECRET'),
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
    folder: process.env.CLOUDINARY_FOLDER || 'naizkhan'
  },
  otpDevMode: process.env.OTP_DEV_MODE === 'true',
  sms: {
    apiUrl: process.env.SMS_API_URL || '',
    apiKey: process.env.SMS_API_KEY || '',
    sender: process.env.SMS_SENDER || 'Naizkhan'
  },
  // Админ мэдэгдэл (Resend → Gmail)
  notify: {
    resendApiKey: process.env.RESEND_API_KEY || '',
    from: process.env.NOTIFY_FROM || 'Naizkhan <onboarding@resend.dev>',
    to: process.env.ADMIN_NOTIFY_EMAIL || '',
    adminUrl: (process.env.ADMIN_URL || 'http://localhost:3001').replace(/\/$/, '')
  },
  superadmin: {
    email: process.env.SUPERADMIN_EMAIL || '',
    password: process.env.SUPERADMIN_PASSWORD || ''
  }
};

if (config.nodeEnv === 'production' && config.otpDevMode) {
  console.warn('⚠️  OTP_DEV_MODE=true байна production дээр! Хэн ч кодыг API хариунаас харж чадна. Унтраа.');
}
