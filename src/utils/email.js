const nodemailer = require('nodemailer');
const logger = require('./logger');

// Setup generic transport
// In production, configure with Resend, Sendgrid, or SMTP credentials via ENV
const createTransporter = async () => {
  if (process.env.NODE_ENV === 'production' && process.env.SMTP_HOST) {
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
  }

  // Fallback to test account for dev/staging if no SMTP vars provided
  const testAccount = await nodemailer.createTestAccount();
  return nodemailer.createTransport({
    host: "smtp.ethereal.email",
    port: 587,
    secure: false,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass,
    },
  });
};

const sendItineraryNotificationEmail = async (to, { title, time, type, description }) => {
  try {
    const transporter = await createTransporter();

    let icon = "📍";
    if (type === 'TRAVEL') icon = "🚗";
    if (type === 'ACTIVITY') icon = "🎯";

    const info = await transporter.sendMail({
      from: '"Travenic Guide" <guide@travenic.com>',
      to: to,
      subject: `Upcoming Event: ${title} at ${time}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 30px; text-align: center; color: white;">
            <h1 style="margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.025em;">TRAVENIC GUIDE</h1>
            <p style="margin-top: 8px; opacity: 0.8; font-size: 14px; font-weight: 600;">Your Smart Travel Companion</p>
          </div>
          <div style="padding: 40px; background: white;">
            <div style="text-align: center; margin-bottom: 30px;">
              <span style="font-size: 48px;">${icon}</span>
            </div>
            <h2 style="color: #1e293b; font-size: 20px; font-weight: 700; text-align: center; margin-bottom: 8px;">Upcoming ${type === 'TRAVEL' ? 'Departure' : 'Event'}</h2>
            <p style="color: #64748b; text-align: center; margin-top: 0;">Scheduled for <strong>${time}</strong></p>
            
            <div style="background: #f8fafc; border-radius: 12px; padding: 20px; margin: 30px 0; border-left: 4px solid #4f46e5;">
              <h3 style="margin: 0 0 8px 0; color: #1e293b; font-size: 16px;">${title}</h3>
              <p style="margin: 0; color: #475569; font-size: 14px; line-height: 1.5;">${description || "It's time to head to your next spot. Don't forget your essentials!"}</p>
            </div>

            <div style="text-align: center;">
              <a href="http://localhost:3000/dashboard" style="display: inline-block; padding: 14px 32px; background-color: #4f46e5; color: white; text-decoration: none; border-radius: 12px; font-weight: 700; font-size: 14px; box-shadow: 0 10px 15px -3px rgba(79, 70, 229, 0.3);">Open Live Dashboard</a>
            </div>
          </div>
          <div style="background: #f1f5f9; padding: 20px; text-align: center; color: #94a3b8; font-size: 12px;">
            <p>© 2026 Travenic. All rights reserved.</p>
            <p>You're receiving this because you have an ongoing trip on Travenic.</p>
          </div>
        </div>
      `,
    });

    logger.info(`Itinerary notification email sent to ${to}. Message ID: ${info.messageId}`);
    if (info.messageId && process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    logger.error('Itinerary notification email failed:', error);
    return false;
  }
};

const sendPasswordResetEmail = async (to, resetUrl) => {
  try {
    const transporter = await createTransporter();

    const info = await transporter.sendMail({
      from: '"Travenic Support" <support@travenic.com>',
      to: to,
      subject: "🔒 Reset your Travenic Password",
      text: `You requested a password reset. Click this link: ${resetUrl}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; text-align: center;">
          <h2 style="color: #4f46e5;">Travenic Password Reset</h2>
          <p style="color: #4b5563; font-size: 16px;">We received a request to reset your password. Click the button below to choose a new one:</p>
          <a href="${resetUrl}" style="display: inline-block; padding: 12px 24px; background-color: #4f46e5; color: white; text-decoration: none; border-radius: 8px; font-weight: bold; margin: 20px 0;">Reset Password</a>
          <p style="color: #9ca3af; font-size: 12px; margin-top: 30px;">If you didn't request this, you can safely ignore this email.</p>
        </div>
      `,
    });

    logger.info(`Password reset email sent to ${to}. Message ID: ${info.messageId}`);
    if (info.messageId && process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    logger.error('Email send failed:', error);
    return false;
  }
};

const sendVtmEmail = async (to, { title, body, type }) => {
  try {
    const transporter = await createTransporter();

    const icons = { MORNING_BRIEF: '☀️', TRIP_START: '🎒', TRIP_END: '👋', BLOCK_REMINDER: '📍', TRANSIT_ALERT: '🚌', SYSTEM: '🔔' };
    const icon = icons[type] || '🔔';
    const htmlBody = String(body).replace(/\n/g, '<br/>');

    const info = await transporter.sendMail({
      from: '"Travenic Travel Manager" <vtm@travenic.com>',
      to,
      subject: `${icon} ${title}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #0ea5e9 0%, #4f46e5 100%); padding: 30px; text-align: center; color: white;">
            <h1 style="margin: 0; font-size: 22px; font-weight: 800; letter-spacing: -0.025em;">TRAVENIC TRAVEL MANAGER</h1>
            <p style="margin-top: 8px; opacity: 0.85; font-size: 13px; font-weight: 600;">Your on-trip companion</p>
          </div>
          <div style="padding: 36px; background: white;">
            <div style="text-align: center; margin-bottom: 20px;"><span style="font-size: 44px;">${icon}</span></div>
            <h2 style="color: #1e293b; font-size: 20px; font-weight: 700; text-align: center; margin-bottom: 20px;">${title}</h2>
            <div style="background: #f8fafc; border-radius: 12px; padding: 20px; border-left: 4px solid #0ea5e9; color: #475569; font-size: 14px; line-height: 1.7;">${htmlBody}</div>
            <div style="text-align: center; margin-top: 28px;">
              <a href="${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/today" style="display: inline-block; padding: 14px 32px; background-color: #0ea5e9; color: white; text-decoration: none; border-radius: 12px; font-weight: 700; font-size: 14px;">Open Today's Plan</a>
            </div>
          </div>
          <div style="background: #f1f5f9; padding: 18px; text-align: center; color: #94a3b8; font-size: 12px;">
            <p style="margin: 0;">You're receiving this because you have a trip on Travenic. We only email the moments that matter.</p>
          </div>
        </div>
      `,
    });

    logger.info(`VTM email sent to ${to}. Message ID: ${info.messageId}`);
    if (info.messageId && process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    logger.error('VTM email failed:', error.message);
    return false;
  }
};

const sendOtpEmail = async (to, otpCode) => {
  try {
    const transporter = await createTransporter();

    const info = await transporter.sendMail({
      from: '"Travenic Authentication" <auth@travenic.com>',
      to: to,
      subject: `🔑 Your Travenic Verification Code: ${otpCode}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background: #ffffff;">
          <div style="background: linear-gradient(135deg, #0ea5e9 0%, #4f46e5 100%); padding: 32px 24px; text-align: center; color: white;">
            <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: -0.02em;">TRAVENIC</h1>
            <p style="margin: 6px 0 0; opacity: 0.9; font-size: 14px;">Smart Travel Experience</p>
          </div>
          <div style="padding: 36px 28px; text-align: center;">
            <p style="color: #334155; font-size: 16px; margin: 0 0 20px;">Use the following One-Time Password (OTP) to securely log in or verify your account:</p>
            <div style="background: #f1f5f9; border-radius: 12px; padding: 18px 24px; display: inline-block; margin: 10px 0 24px; border: 1px dashed #cbd5e1;">
              <span style="font-family: monospace; font-size: 36px; font-weight: 800; letter-spacing: 8px; color: #4f46e5;">${otpCode}</span>
            </div>
            <p style="color: #64748b; font-size: 13px; margin: 0 0 8px;">This code is valid for <strong>10 minutes</strong>. Do not share it with anyone.</p>
            <p style="color: #94a3b8; font-size: 12px; margin: 0;">If you did not request this verification code, please ignore this email.</p>
          </div>
          <div style="background: #f8fafc; padding: 16px; text-align: center; color: #94a3b8; font-size: 12px; border-top: 1px solid #e2e8f0;">
            © 2026 Travenic Inc. All rights reserved.
          </div>
        </div>
      `,
    });

    logger.info(`OTP email sent to ${to}. Message ID: ${info.messageId}`);
    if (info.messageId && process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    logger.error('sendOtpEmail failed:', error);
    return false;
  }
};

module.exports = {
  sendPasswordResetEmail,
  sendItineraryNotificationEmail,
  sendVtmEmail,
  sendOtpEmail,
};
