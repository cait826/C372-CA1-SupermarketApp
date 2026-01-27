const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const paypalService = require('../services/paypal');
const netsService = require('../services/nets');

const PaymentController = {
    // Admin: refund an order (tries providers then falls back to manual)
    async refundOrder(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const user = req.session.user;
        const isAdmin = Boolean(user.isAdmin || user.is_admin || user.role === 'admin' || user.username === 'admin');
        if (!isAdmin) return res.status(403).send('Forbidden');

        const orderId = parseInt(req.params.id, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        // Find latest refund_request reason (if any)
        Transaction.findLatestByOrder(orderId, 'refund_request', (rErr, rRow) => {
            if (rErr) console.error('Transaction.findLatestByOrder (refund_request) error:', rErr);
            const refundReason = (rRow && (rRow.reason || rRow.provider_payer_id)) || null;

            // helper to perform manual fallback
            const handleManual = () => {
                const refundTx = {
                    order_id: orderId,
                    users_id: req.session.user.id,
                    payment_provider: 'manual',
                    provider_order_id: null,
                    provider_payer_id: null,
                    amount: null,
                    currency: 'SGD',
                    status: 'Refunded',
                    reason: refundReason || null
                };

                Transaction.create(refundTx, (createErr) => {
                    if (createErr) console.error('Failed to record manual refund transaction:', createErr);
                    Order.approveRefund(orderId, (apErr) => {
                        if (apErr) {
                            console.error('Order.approveRefund error (manual):', apErr);
                            return res.status(500).send('Failed to approve refund');
                        }
                        return res.redirect('/manageOrders');
                    });
                });
            };

            // Try PayPal refund first
            Transaction.findLatestByOrder(orderId, 'paypal', (txErr, txRow) => {
                if (txErr) {
                    console.error('Transaction.findLatestByOrder (paypal) error:', txErr);
                }

                if (txRow && txRow.provider_order_id) {
                    const captureId = txRow.provider_order_id;
                    const amount = txRow.amount || 0;

                    paypalService.refundCapture(captureId, amount)
                        .then(refundRes => {
                            const refundId = (refundRes && (refundRes.id || refundRes.refund_id)) || null;
                            const status = (refundRes && (refundRes.status || refundRes.status_code)) || 'Refunded';

                            const refundTx = {
                                order_id: orderId,
                                users_id: req.session.user.id,
                                payment_provider: 'paypal',
                                provider_order_id: refundId,
                                provider_payer_id: null,
                                amount: amount,
                                currency: (refundRes && refundRes.currency) || 'SGD',
                                status: status,
                                reason: refundReason || null
                            };

                            Transaction.create(refundTx, (createErr) => {
                                if (createErr) console.error('Failed to record refund transaction:', createErr);

                                const providerConfirmed = refundRes && (refundRes.status === 'COMPLETED' || refundId);
                                if (providerConfirmed) {
                                    return Order.approveRefund(orderId, (apErr2) => {
                                        if (apErr2) {
                                            console.error('Order.approveRefund error after provider refund:', apErr2);
                                            return res.status(500).send('Failed to approve refund');
                                        }
                                        return res.redirect('/manageOrders');
                                    });
                                } else {
                                    return res.redirect('/manageOrders');
                                }
                            });
                        })
                        .catch(pErr => {
                            console.error('PayPal refund error:', pErr);
                            // Try NETS
                            Transaction.findLatestByOrder(orderId, 'nets', (netsErr, netsTx) => {
                                if (netsErr) {
                                    console.error('Transaction.findLatestByOrder (nets) error:', netsErr);
                                    return handleManual();
                                }

                                if (netsTx && (netsTx.provider_order_id || netsTx.provider_payer_id)) {
                                    const txnRetrievalRef = netsTx.provider_order_id || netsTx.provider_payer_id;
                                    const netsAmount = netsTx.amount || 0;

                                    netsService.refundPayment(txnRetrievalRef, netsAmount)
                                        .then(nRes => {
                                            const providerRefundId = (nRes && (nRes.result && nRes.result.data && nRes.result.data.refund_ref)) || (nRes && nRes.refund_ref) || txnRetrievalRef;
                                            const success = nRes && ((nRes.result && nRes.result.data && nRes.result.data.response_code === '00') || nRes.success);

                                            const refundTx = {
                                                order_id: orderId,
                                                users_id: req.session.user.id,
                                                payment_provider: 'nets',
                                                provider_order_id: providerRefundId,
                                                provider_payer_id: null,
                                                amount: netsAmount,
                                                currency: 'SGD',
                                                status: success ? 'Refunded' : 'Failed',
                                                reason: refundReason || null
                                            };

                                            Transaction.create(refundTx, (cErr) => {
                                                if (cErr) console.error('Failed to record NETS refund transaction:', cErr);
                                                if (success) {
                                                    return Order.approveRefund(orderId, (apErr5) => {
                                                        if (apErr5) {
                                                            console.error('Order.approveRefund error after NETS refund:', apErr5);
                                                            return res.status(500).send('Failed to approve refund');
                                                        }
                                                        return res.redirect('/manageOrders');
                                                    });
                                                } else {
                                                    return res.redirect('/manageOrders');
                                                }
                                            });
                                        })
                                        .catch(nErr => {
                                            console.error('NETS refund error (after PayPal failure):', nErr);
                                            return handleManual();
                                        });
                                } else {
                                    return handleManual();
                                }
                            });
                        });
                    return;
                }

                // No PayPal provider tx found; attempt NETS directly
                Transaction.findLatestByOrder(orderId, 'nets', (netsErr2, netsTx2) => {
                    if (netsErr2) {
                        console.error('Transaction.findLatestByOrder (nets) error:', netsErr2);
                        return handleManual();
                    }

                    if (netsTx2 && (netsTx2.provider_order_id || netsTx2.provider_payer_id)) {
                        const txnRetrievalRef = netsTx2.provider_order_id || netsTx2.provider_payer_id;
                        const netsAmount = netsTx2.amount || 0;

                        netsService.refundPayment(txnRetrievalRef, netsAmount)
                            .then(nRes => {
                                const providerRefundId = (nRes && (nRes.result && nRes.result.data && nRes.result.data.refund_ref)) || (nRes && nRes.refund_ref) || txnRetrievalRef;
                                const success = nRes && ((nRes.result && nRes.result.data && nRes.result.data.response_code === '00') || nRes.success);

                                const refundTx = {
                                    order_id: orderId,
                                    users_id: req.session.user.id,
                                    payment_provider: 'nets',
                                    provider_order_id: providerRefundId,
                                    provider_payer_id: null,
                                    amount: netsAmount,
                                    currency: 'SGD',
                                    status: success ? 'Refunded' : 'Failed',
                                    reason: refundReason || null
                                };

                                Transaction.create(refundTx, (cErr2) => {
                                    if (cErr2) console.error('Failed to record NETS refund transaction:', cErr2);
                                    if (success) {
                                        return Order.approveRefund(orderId, (apErr6) => {
                                            if (apErr6) {
                                                console.error('Order.approveRefund error after NETS refund:', apErr6);
                                                return res.status(500).send('Failed to approve refund');
                                            }
                                            return res.redirect('/manageOrders');
                                        });
                                    } else {
                                        return res.redirect('/manageOrders');
                                    }
                                });
                            })
                            .catch(nErr2 => {
                                console.error('NETS refund error:', nErr2);
                                return handleManual();
                            });
                    } else {
                        return handleManual();
                    }
                });
            });
        });
    }
    ,

    // Create PayPal order (used by client to begin checkout)
    async createPaypalOrder(req, res) {
        try {
            const amount = req.session.pendingPayment && req.session.pendingPayment.total;
            if (!amount) return res.status(400).json({ error: 'No pending payment amount' });

            const order = await paypalService.createOrder(String(amount));
            const id = order && (order.id || (Array.isArray(order) && order[0] && order[0].id));
            return res.json({ id });
        } catch (err) {
            console.error('Error creating PayPal order:', err);
            return res.status(500).json({ error: 'PayPal create order failed' });
        }
    },

    // Capture PayPal order after client approval
    async capturePaypalOrder(req, res) {
        try {
            const orderID = req.body.orderID || req.body.orderId || req.body.id;
            if (!orderID) return res.status(400).json({ error: 'Missing orderID' });

            const capture = await paypalService.captureOrder(orderID);

            const success = capture && (capture.status === 'COMPLETED' || (capture.purchase_units && capture.purchase_units[0] && capture.purchase_units[0].payments && capture.purchase_units[0].payments.captures && capture.purchase_units[0].payments.captures[0] && capture.purchase_units[0].payments.captures[0].status === 'COMPLETED'));

            if (success) {
                try {
                    const repayOrderId = req.session && req.session.pendingPayment && req.session.pendingPayment.repayOrderId ? Number(req.session.pendingPayment.repayOrderId) : null;

                    let orderIdToUse = null;
                    let amount = req.session && req.session.pendingPayment && req.session.pendingPayment.total ? req.session.pendingPayment.total : 0;

                    if (repayOrderId) {
                        orderIdToUse = repayOrderId;
                        Order.updateStatus(orderIdToUse, 'Completed', (updErr) => {
                            if (updErr) console.error('Failed to update existing order status after payment:', updErr);
                        });
                        try { delete req.session.pendingPayment; } catch (e) {}
                    } else {
                        const result = await require('./OrderController').finalizePaidOrder(req);
                        orderIdToUse = result.orderId;
                        amount = result.total || amount;
                    }

                    let captureId = null;
                    try {
                        captureId = (capture && capture.purchase_units && capture.purchase_units[0] && capture.purchase_units[0].payments && capture.purchase_units[0].payments.captures && capture.purchase_units[0].payments.captures[0] && capture.purchase_units[0].payments.captures[0].id) || capture.id || null;
                    } catch (e) { captureId = null; }

                    const tx = {
                        order_id: orderIdToUse,
                        users_id: req.session.user.id,
                        payment_provider: 'paypal',
                        provider_order_id: captureId,
                        provider_payer_id: (capture && capture.payer && capture.payer.payer_id) || null,
                        amount: amount || 0,
                        currency: 'SGD',
                        status: 'Completed',
                        reason: null
                    };

                    Transaction.create(tx, (txErr) => {
                        if (txErr) console.error('Failed to record PayPal transaction:', txErr);
                        return res.json({ success: true, redirect: `/checkoutconfirm/${orderIdToUse}` });
                    });
                } catch (err) {
                    console.error('Error finalizing order after PayPal capture:', err);
                    return res.status(500).json({ error: 'Payment finalize failed' });
                }
            } else {
                return res.status(400).json({ error: 'PayPal capture not successful' });
            }
        } catch (err) {
            console.error('Error capturing PayPal order:', err);
            return res.status(500).json({ error: 'PayPal capture failed' });
        }
    },

    // Generate NETS QR (delegates to service)
    async generateNetsQr(req, res) {
        return require('../services/nets').generateQrCode(req, res);
    },

    // NETS success callback — finalize order and record transaction
    async netsSuccess(req, res) {
        try {
            const repayOrderId = req.session && req.session.pendingPayment && req.session.pendingPayment.repayOrderId ? Number(req.session.pendingPayment.repayOrderId) : null;
            let orderIdToUse = null;
            const ref = req.session && req.session.pendingPayment && req.session.pendingPayment.txnRetrievalRef ? req.session.pendingPayment.txnRetrievalRef : null;
            let amount = req.session && req.session.pendingPayment && req.session.pendingPayment.total ? req.session.pendingPayment.total : 0;

            if (repayOrderId) {
                orderIdToUse = repayOrderId;
                Order.updateStatus(orderIdToUse, 'Completed', (updErr) => {
                    if (updErr) console.error('Failed to update existing order status after NETS payment:', updErr);
                });
                try { delete req.session.pendingPayment; } catch (e) {}
            } else {
                const result = await require('./OrderController').finalizePaidOrder(req);
                orderIdToUse = result.orderId;
                amount = result.total || amount;
            }

            const tx = {
                order_id: orderIdToUse,
                users_id: req.session.user.id,
                payment_provider: 'nets',
                provider_order_id: ref,
                provider_payer_id: null,
                amount: amount,
                currency: 'SGD',
                status: 'Completed',
                reason: null
            };

            Transaction.create(tx, (txErr) => {
                if (txErr) console.error('Failed to record NETS transaction:', txErr);
                return res.redirect(`/checkoutconfirm/${orderIdToUse}`);
            });
        } catch (err) {
            console.error('Error finalizing order after NETS success:', err);
            req.flash('error', 'Payment failed');
            return res.redirect('/checkout');
        }
    }
};

module.exports = PaymentController;
