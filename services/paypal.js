const fetch = require('node-fetch');


const PAYPAL_CLIENT = process.env.PAYPAL_CLIENT_ID;
const PAYPAL_SECRET = process.env.PAYPAL_CLIENT_SECRET;
// Allow explicit API URL, or derive from PAYPAL_ENVIRONMENT (SANDBOX | LIVE)
let PAYPAL_API = process.env.PAYPAL_API;
const PAYPAL_ENV = (process.env.PAYPAL_ENVIRONMENT || process.env.PAYPAL_ENV || 'SANDBOX').toUpperCase();
if (!PAYPAL_API) {
  if (PAYPAL_ENV === 'LIVE' || PAYPAL_ENV === 'PRODUCTION') {
    PAYPAL_API = 'https://api-m.paypal.com';
  } else {
    PAYPAL_API = 'https://api-m.sandbox.paypal.com';
  }
}
// Only log PayPal API details when explicitly debugging
if ((process.env.DEBUG_PAYPAL || '').toLowerCase() === 'true') {
  console.log('PayPal service using API:', PAYPAL_API, 'env:', PAYPAL_ENV);
}

async function getAccessToken() {
  const response = await fetch(`${PAYPAL_API}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + Buffer.from(PAYPAL_CLIENT + ':' + PAYPAL_SECRET).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  const data = await response.json();
  return data.access_token;
}

async function createOrder(amount) {
  const accessToken = await getAccessToken();
  const response = await fetch(`${PAYPAL_API}/v2/checkout/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [{
        amount: {
          currency_code: 'SGD',
          value: amount
        }
      }]
    })
  });
  return await response.json();
}

async function captureOrder(orderId) {
  const accessToken = await getAccessToken();
  const response = await fetch(`${PAYPAL_API}/v2/checkout/orders/${orderId}/capture`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`
    }
  });
  const data = await response.json();
  console.log('PayPal captureOrder response:', data);
  return data;
}

// Refund a captured payment (captureId) — sandbox
async function refundCapture(captureId, amount) {
  const accessToken = await getAccessToken();
  const url = `${PAYPAL_API}/v2/payments/captures/${captureId}/refund`;
  const body = {
    amount: {
      currency_code: 'SGD',
      value: String(Number(amount).toFixed(2))
    }
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`
    },
    body: JSON.stringify(body)
  });

  const data = await response.json();
  console.log('PayPal refund response:', data);
  return data;
}

module.exports = { createOrder, captureOrder, refundCapture };