const nodemailer = require('nodemailer');
const logger = require('./logger');

let transporterInstance = null;
let isEthereal = false;

const createTransporter = async (forceEthereal = false) => {
  if (transporterInstance && !forceEthereal) return transporterInstance;

  if (process.env.SMTP_HOST && !forceEthereal) {
    transporterInstance = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    isEthereal = false;
    return transporterInstance;
  }

  // Fallback to test account for dev/staging if no SMTP vars provided or forced
  const testAccount = await nodemailer.createTestAccount();
  transporterInstance = nodemailer.createTransport({
    host: "smtp.ethereal.email",
    port: 587,
    secure: false,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass,
    },
  });
  isEthereal = true;
  return transporterInstance;
};

const sendItineraryNotificationEmail = async (to, { title, time, type, description }) => {
  let transporter;
  let info;
  
  let icon = "📍";
  if (type === 'TRAVEL') icon = "🚗";
  if (type === 'ACTIVITY') icon = "🌟";

  const mailOptions = {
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
  };

  try {
    transporter = await createTransporter();
    info = await transporter.sendMail(mailOptions);
    logger.info(`Itinerary notification email sent to ${to}. Message ID: ${info.messageId}`);
    if (isEthereal && info.messageId) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    if (process.env.SMTP_HOST && !isEthereal) {
      logger.warn(`Primary SMTP failed (${error.message}). Falling back to Ethereal E-mail for testing...`);
      try {
        transporter = await createTransporter(true); // force Ethereal
        info = await transporter.sendMail(mailOptions);
        logger.info(`Itinerary notification email sent to ${to} (Ethereal Fallback). Message ID: ${info.messageId}`);
        logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
        return true;
      } catch (fallbackError) {
        logger.error('Itinerary notification email fallback failed:', fallbackError);
        return false;
      }
    }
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
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 40px 20px; text-align: center; color: white;">
            <div style="font-size: 32px; font-weight: 800; margin-bottom: 8px; letter-spacing: -0.02em;">TRAVENIC</div>
            <div style="height: 2px; width: 40px; background: rgba(255,255,255,0.3); margin: 0 auto 16px auto;"></div>
            <h1 style="margin: 0; font-size: 20px; font-weight: 600; opacity: 0.9;">Password Reset Request</h1>
          </div>
          <div style="padding: 40px; background: white; text-align: center;">
            <div style="width: 64px; height: 64px; background: #f5f3ff; border-radius: 20px; display: flex; align-items: center; justify-content: center; margin: 0 auto 24px auto;">
              <span style="font-size: 32px;">🔑</span>
            </div>
            <h2 style="color: #1e293b; font-size: 22px; font-weight: 700; margin-bottom: 16px;">Secure your account</h2>
            <p style="color: #64748b; font-size: 16px; line-height: 1.6; margin-bottom: 32px;">We received a request to reset your password. No worries, it happens! Click the button below to choose a new, strong password.</p>
            
            <a href="${resetUrl}" style="display: inline-block; padding: 16px 40px; background-color: #4f46e5; color: white; text-decoration: none; border-radius: 14px; font-weight: 700; font-size: 16px; box-shadow: 0 10px 15px -3px rgba(79, 70, 229, 0.3);">Reset Password</a>
            
            <div style="margin-top: 40px; padding-top: 32px; border-top: 1px solid #f1f5f9;">
              <p style="color: #94a3b8; font-size: 13px; margin-bottom: 8px;">If you didn't request this, you can safely ignore this email.</p>
              <p style="color: #94a3b8; font-size: 13px;">This link will expire in 1 hour for your security.</p>
            </div>
          </div>
          <div style="background: #f8fafc; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; font-weight: 500;">
            <p style="margin: 0;">© 2026 Travenic. Your journey, perfected.</p>
          </div>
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

const sendVerificationEmail = async (to, verificationUrl) => {
  try {
    const transporter = await createTransporter();
    
    const info = await transporter.sendMail({
      from: '"Travenic Support" <support@travenic.com>',
      to: to,
      subject: "✉️ Verify your Travenic Email",
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 40px 20px; text-align: center; color: white;">
            <div style="font-size: 32px; font-weight: 800; margin-bottom: 8px; letter-spacing: -0.02em;">TRAVENIC</div>
            <div style="height: 2px; width: 40px; background: rgba(255,255,255,0.3); margin: 0 auto 16px auto;"></div>
            <h1 style="margin: 0; font-size: 20px; font-weight: 600; opacity: 0.9;">Welcome to the family!</h1>
          </div>
          <div style="padding: 40px; background: white; text-align: center;">
            <div style="width: 64px; height: 64px; background: #f5f3ff; border-radius: 20px; display: flex; align-items: center; justify-content: center; margin: 0 auto 24px auto;">
              <span style="font-size: 32px;">🌍</span>
            </div>
            <h2 style="color: #1e293b; font-size: 22px; font-weight: 700; margin-bottom: 16px;">Verify your account</h2>
            <p style="color: #64748b; font-size: 16px; line-height: 1.6; margin-bottom: 32px;">We're thrilled to have you on board! To start planning your next great adventure, please confirm your email address by clicking the button below.</p>
            
            <a href="${verificationUrl}" style="display: inline-block; padding: 16px 40px; background-color: #4f46e5; color: white; text-decoration: none; border-radius: 14px; font-weight: 700; font-size: 16px; box-shadow: 0 10px 15px -3px rgba(79, 70, 229, 0.3);">Verify Email Address</a>
            
            <div style="margin-top: 40px; padding-top: 32px; border-top: 1px solid #f1f5f9;">
              <p style="color: #94a3b8; font-size: 13px; margin-bottom: 8px;">If you didn't create an account, you can safely ignore this email.</p>
              <p style="color: #94a3b8; font-size: 13px;">This link will expire in 24 hours.</p>
            </div>
          </div>
          <div style="background: #f8fafc; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; font-weight: 500;">
            <p style="margin: 0;">© 2026 Travenic. All rights reserved.</p>
          </div>
        </div>
      `,
    });

    logger.info(`Verification email sent to ${to}. Message ID: ${info.messageId}`);
    if (info.messageId && process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
      logger.info(`Preview Email URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
    return true;
  } catch (error) {
    logger.error('Verification email failed:', error);
    return false;
  }
};

const sendBookingConfirmationEmail = async (to, bookingDetails) => {
  try {
    const transporter = await createTransporter();
    const { reference, title, date, amount, persons } = bookingDetails;
    
    const info = await transporter.sendMail({
      from: '"Travenic Bookings" <bookings@travenic.com>',
      to: to,
      subject: `✅ Booking Confirmed: ${title}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 40px 20px; text-align: center; color: white;">
            <div style="font-size: 32px; font-weight: 800; margin-bottom: 8px; letter-spacing: -0.02em;">TRAVENIC</div>
            <h1 style="margin: 0; font-size: 20px; font-weight: 600; opacity: 0.9;">Booking Confirmation</h1>
          </div>
          <div style="padding: 40px; background: white;">
            <div style="text-align: center; margin-bottom: 32px;">
              <h2 style="color: #1e293b; font-size: 24px; font-weight: 700; margin-bottom: 8px;">You're all set!</h2>
              <p style="color: #64748b; font-size: 16px;">Your booking has been successfully confirmed and paid.</p>
            </div>

            <div style="background: #f8fafc; border-radius: 20px; padding: 24px; margin-bottom: 32px; border: 1px dashed #e2e8f0;">
              <div style="margin-bottom: 16px;">
                <span style="color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase; tracking-wider: 0.05em;">Booking Reference</span>
                <div style="color: #1e293b; font-size: 18px; font-weight: 700;">#${reference}</div>
              </div>
              <div style="margin-bottom: 16px;">
                <span style="color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase;">Item</span>
                <div style="color: #1e293b; font-size: 16px; font-weight: 600;">${title}</div>
              </div>
              <div style="display: flex; justify-content: space-between;">
                <div>
                  <span style="color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase;">Date</span>
                  <div style="color: #1e293b; font-size: 14px; font-weight: 600;">${date}</div>
                </div>
                <div>
                  <span style="color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase;">Travelers</span>
                  <div style="color: #1e293b; font-size: 14px; font-weight: 600;">${persons} ${persons > 1 ? 'People' : 'Person'}</div>
                </div>
              </div>
            </div>

            <div style="text-align: center;">
              <div style="color: #64748b; font-size: 14px; margin-bottom: 24px;">Need your receipt? Download the official PDF below.</div>
              <a href="http://localhost:3000/dashboard/bookings" style="display: inline-block; padding: 16px 40px; background-color: #10b981; color: white; text-decoration: none; border-radius: 14px; font-weight: 700; font-size: 16px; box-shadow: 0 10px 15px -3px rgba(16, 185, 129, 0.3);">View in Dashboard</a>
            </div>
          </div>
          <div style="background: #f8fafc; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; font-weight: 500;">
            <p style="margin: 0;">© 2026 Travenic. See you on the road!</p>
          </div>
        </div>
      `,
    });

    logger.info(`Booking confirmation email sent to ${to}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    logger.error('Booking confirmation email failed:', error);
    return false;
  }
};

const sendRefundInitiatedEmail = async (to, refundDetails) => {
  try {
    const transporter = await createTransporter();
    const { reference, title, amount } = refundDetails;
    
    const info = await transporter.sendMail({
      from: '"Travenic Bookings" <bookings@travenic.com>',
      to: to,
      subject: `💰 Refund Initiated: ${title}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #64748b 0%, #475569 100%); padding: 40px 20px; text-align: center; color: white;">
            <div style="font-size: 32px; font-weight: 800; margin-bottom: 8px; letter-spacing: -0.02em;">TRAVENIC</div>
            <h1 style="margin: 0; font-size: 20px; font-weight: 600; opacity: 0.9;">Refund Update</h1>
          </div>
          <div style="padding: 40px; background: white;">
            <div style="text-align: center; margin-bottom: 32px;">
              <h2 style="color: #1e293b; font-size: 24px; font-weight: 700; margin-bottom: 8px;">Refund Initiated</h2>
              <p style="color: #64748b; font-size: 16px;">We've processed your cancellation for <b>${title}</b> and initiated your refund.</p>
            </div>

            <div style="background: #f8fafc; border-radius: 20px; padding: 24px; margin-bottom: 32px; border: 1px solid #e2e8f0;">
              <div style="display: flex; justify-content: space-between; margin-bottom: 12px;">
                <span style="color: #94a3b8; font-size: 13px; font-weight: 600;">Refund Amount</span>
                <span style="color: #1e293b; font-size: 15px; font-weight: 700;">INR ${amount.toLocaleString()}</span>
              </div>
              <div style="display: flex; justify-content: space-between;">
                <span style="color: #94a3b8; font-size: 13px; font-weight: 600;">Reference</span>
                <span style="color: #1e293b; font-size: 13px; font-weight: 600;">#${reference}</span>
              </div>
            </div>

            <div style="padding: 20px; background: #fffbeb; border-radius: 16px; border: 1px solid #fef3c7; margin-bottom: 32px;">
              <div style="color: #92400e; font-size: 14px; font-weight: 600; margin-bottom: 4px;">What happens next?</div>
              <div style="color: #b45309; font-size: 13px; line-height: 1.5;">
                The refund has been sent to your original payment method. Depending on your bank, it usually takes <b>5-7 working days</b> to reflect in your account.
              </div>
            </div>

            <div style="text-align: center; color: #94a3b8; font-size: 13px;">
              If you have any questions, please reply to this email or visit our <a href="http://localhost:3000/help" style="color: #475569; font-weight: 600; text-decoration: underline;">Help Center</a>.
            </div>
          </div>
          <div style="background: #f8fafc; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; font-weight: 500;">
            <p style="margin: 0;">© 2026 Travenic. Reliable Travel, Guaranteed.</p>
          </div>
        </div>
      `,
    });

    return true;
  } catch (error) {
    logger.error('Refund email failed:', error);
    return false;
  }
};

const sendCancellationEmail = async (to, cancelDetails) => {
  try {
    const transporter = await createTransporter();
    const { reference, title, reason } = cancelDetails;
    
    const info = await transporter.sendMail({
      from: '"Travenic Bookings" <bookings@travenic.com>',
      to: to,
      subject: `❌ Booking Cancelled: ${title}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <div style="background: linear-gradient(135deg, #ef4444 0%, #b91c1c 100%); padding: 40px 20px; text-align: center; color: white;">
            <div style="font-size: 32px; font-weight: 800; margin-bottom: 8px; letter-spacing: -0.02em;">TRAVENIC</div>
            <h1 style="margin: 0; font-size: 20px; font-weight: 600; opacity: 0.9;">Booking Cancellation</h1>
          </div>
          <div style="padding: 40px; background: white;">
            <div style="text-align: center; margin-bottom: 32px;">
              <h2 style="color: #1e293b; font-size: 24px; font-weight: 700; margin-bottom: 8px;">Cancellation Confirmed</h2>
              <p style="color: #64748b; font-size: 16px;">Your booking for <b>${title}</b> has been cancelled successfully.</p>
            </div>

            <div style="background: #f8fafc; border-radius: 20px; padding: 24px; margin-bottom: 32px; border: 1px solid #e2e8f0;">
              <div style="display: flex; justify-content: space-between; margin-bottom: 12px;">
                <span style="color: #94a3b8; font-size: 13px; font-weight: 600;">Status</span>
                <span style="color: #ef4444; font-size: 13px; font-weight: 700;">CANCELLED (NO REFUND)</span>
              </div>
              <div style="display: flex; justify-content: space-between; margin-bottom: 12px;">
                <span style="color: #94a3b8; font-size: 13px; font-weight: 600;">Reference</span>
                <span style="color: #1e293b; font-size: 13px; font-weight: 600;">#${reference}</span>
              </div>
              <div style="display: flex; justify-content: space-between;">
                <span style="color: #94a3b8; font-size: 13px; font-weight: 600;">Policy Note</span>
                <span style="color: #1e293b; font-size: 13px; font-weight: 600; text-align: right;">${reason}</span>
              </div>
            </div>

            <div style="text-align: center; color: #94a3b8; font-size: 13px;">
              If you have any questions, please reply to this email or visit our <a href="http://localhost:3000/help" style="color: #475569; font-weight: 600; text-decoration: underline;">Help Center</a>.
            </div>
          </div>
          <div style="background: #f8fafc; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; font-weight: 500;">
            <p style="margin: 0;">© 2026 Travenic. Reliable Travel, Guaranteed.</p>
          </div>
        </div>
      `,
    });

    return true;
  } catch (error) {
    logger.error('Cancellation email failed:', error);
    return false;
  }
};

module.exports = {
  sendPasswordResetEmail,
  sendItineraryNotificationEmail,
  sendVerificationEmail,
  sendBookingConfirmationEmail,
  sendRefundInitiatedEmail,
  sendCancellationEmail,
};
