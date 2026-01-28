const Stripe = require('stripe');

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
if (!STRIPE_SECRET_KEY) {
  console.warn('STRIPE_SECRET_KEY is not set. Stripe payments will fail.');
}

const stripe = Stripe(STRIPE_SECRET_KEY || 'sk_test_placeholder');

const toCents = (amount) => Math.max(0, Math.round(Number(amount || 0) * 100));

const StripeService = {
  async createPaymentIntent(amount, options = {}) {
    const cents = toCents(amount);
    if (!cents) throw new Error('Invalid amount for Stripe payment');

    return stripe.paymentIntents.create({
      amount: cents,
      currency: 'sgd',
      payment_method_types: ['card'],
      metadata: {
        type: options.type || 'order',
        userId: options.userId || '',
        repayOrderId: options.repayOrderId || ''
      }
    });
  },

  async retrievePaymentIntent(paymentIntentId) {
    return stripe.paymentIntents.retrieve(paymentIntentId);
  },

  async refundPayment(paymentIntentId, amount) {
    if (!paymentIntentId) throw new Error('Missing paymentIntentId for refund');
    const cents = amount ? toCents(amount) : null;
    return stripe.refunds.create({
      payment_intent: paymentIntentId,
      ...(cents ? { amount: cents } : {})
    });
  }
};

module.exports = StripeService;
