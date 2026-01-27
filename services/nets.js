const axios = require("axios");

exports.generateQrCode = async (req, res) => {
  // Prefer explicit cartTotal from request body (API), otherwise fall back to session.pendingPayment.total
  let cartTotal = null;
  try {
    cartTotal = (req.body && req.body.cartTotal) ? Number(req.body.cartTotal) : null;
  } catch (e) {
    cartTotal = null;
  }
  if (cartTotal == null && req.session && req.session.pendingPayment && req.session.pendingPayment.total) {
    cartTotal = Number(req.session.pendingPayment.total);
  }
  if (cartTotal == null) cartTotal = 0;
  console.log('NETS generateQrCode called with cartTotal =', cartTotal);
  try {
    const requestBody = {
      txn_id: "sandbox_nets|m|8ff8e5b6-d43e-4786-8ac5-7accf8c5bd9b",
      amt_in_dollars: cartTotal,
      notify_mobile: 0,
    };

    const response = await axios.post(
      `https://sandbox.nets.openapipaas.com/api/v1/common/payments/nets-qr/request`,
      requestBody,
      {
        headers: {
          "api-key": process.env.API_KEY,
          "project-id": process.env.PROJECT_ID,
        },
      }
    );

    const getCourseInitIdParam = () => {
      try {
        require.resolve("./../course_init_id");
        const { courseInitId } = require("../course_init_id");
        console.log("Loaded courseInitId:", courseInitId);

        return courseInitId ? `${courseInitId}` : "";
      } catch (error) {
        return "";
      }
    };

    const qrData = response && response.data && response.data.result && response.data.result.data ? response.data.result.data : null;
    console.log('NETS response:', response && response.data ? response.data : response);
    console.log({ qrData });

    if (
      qrData.response_code === "00" &&
      qrData.txn_status === 1 &&
      qrData.qr_code
    ) {
      console.log("QR code generated successfully");

      // Store transaction retrieval reference for later use
      const txnRetrievalRef = qrData.txn_retrieval_ref;
      // Save to session so we can record a transaction when payment completes
      try {
        if (!req.session) req.session = {};
        req.session.pendingPayment = req.session.pendingPayment || {};
        req.session.pendingPayment.txnRetrievalRef = txnRetrievalRef;
        req.session.pendingPayment.total = cartTotal;
      } catch (e) {
        // ignore
      }
      const courseInitId = getCourseInitIdParam();

      const webhookUrl = `https://sandbox.nets.openapipaas.com/api/v1/common/payments/nets/webhook?txn_retrieval_ref=${txnRetrievalRef}&course_init_id=${courseInitId}`;

      console.log("Transaction retrieval ref:" + txnRetrievalRef);
      console.log("courseInitId:" + courseInitId);
      console.log("webhookUrl:" + webhookUrl);

      
      // Render the QR code page with required data
      res.render("netsQr", {
        total: cartTotal,
        title: "Scan to Pay",
        qrCodeUrl: `data:image/png;base64,${qrData.qr_code}`,
        txnRetrievalRef: txnRetrievalRef,
        courseInitId: courseInitId,
        networkCode: qrData.network_status,
        timer: 300, // Timer in seconds
        webhookUrl: webhookUrl,
         fullNetsResponse: response.data,
        apiKey: process.env.API_KEY,
        projectId: process.env.PROJECT_ID,
      });
    } else {
      // Handle partial or failed responses
      let errorMsg = 'An error occurred while generating the QR code.';
      const responseCode = qrData && qrData.response_code ? qrData.response_code : 'N.A.';
      const instructions = qrData && qrData.instruction ? qrData.instruction : '';
      if (qrData && typeof qrData.network_status !== 'undefined' && qrData.network_status !== 0) {
        errorMsg = qrData.error_message || 'Transaction failed. Please try again.';
      }
      console.error('NETS QR generation failed or returned non-ready status', { responseCode, qrData });
      res.render('netsQrFail', {
        title: 'Error',
        responseCode: responseCode,
        instructions: instructions,
        errorMsg: errorMsg,
      });
    }
  } catch (error) {
    console.error('Error in generateQrCode:', error && (error.response ? error.response.data : error.message || error));
    // Render failure page with available message
    req.flash('error', 'NETS QR generation failed. Please try again later.');
    return res.redirect('/nets-qr/fail');
  }
};

// Attempt to refund a NETS transaction in sandbox. The exact NETS refund API
// may vary; use `process.env.NETS_REFUND_API` to override if needed.
exports.refundPayment = async (txnRetrievalRef, amount) => {
  const refundUrl = process.env.NETS_REFUND_API || 'https://sandbox.nets.openapipaas.com/api/v1/common/payments/nets-qr/refund';

  const body = {
    txn_retrieval_ref: txnRetrievalRef,
    amount: amount
  };

  try {
    const response = await axios.post(refundUrl, body, {
      headers: {
        'api-key': process.env.API_KEY,
        'project-id': process.env.PROJECT_ID,
        'Content-Type': 'application/json'
      }
    });

    console.log('NETS refund response:', response.data);
    return response.data;
  } catch (err) {
    console.error('Error calling NETS refund API:', err && err.response ? err.response.data : err.message);
    throw err;
  }
};
