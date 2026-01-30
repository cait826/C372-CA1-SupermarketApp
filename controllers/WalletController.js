const Wallet = require('../models/Wallet');
const Transaction = require('../models/Transaction');
const User = require('../models/User');

const WalletController = {
    // GET /wallet
    view(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = Number(req.session.user.id);

        Wallet.getBalance(userId, (bErr, bal) => {
            if (bErr) {
                console.error('Wallet.getBalance error:', bErr);
                req.flash('error', 'Unable to load wallet');
                return res.redirect('/user-dashboard');
            }

            User.getLoyaltyPoints(userId, (pErr, points) => {
                if (pErr) console.error('User.getLoyaltyPoints error:', pErr);
                Wallet.listTransactions(userId, (tErr, rows) => {
                    if (tErr) {
                        console.error('Wallet.listTransactions error:', tErr);
                        return res.render('user_wallet', { balance: bal || 0, transactions: [], user: req.session.user, loyaltyPoints: Number(points || 0) });
                    }

                    return res.render('user_wallet', { balance: bal || 0, transactions: rows || [], user: req.session.user, loyaltyPoints: Number(points || 0) });
                });
            });
        });
    },

    // POST /wallet/topup -> set session pendingPayment for topup and redirect to /payment
    topup(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const amount = Number(req.body.amount || req.body.topupAmount || 0);
        if (!amount || amount <= 0) {
            req.flash('error', 'Invalid top-up amount');
            return res.redirect('/wallet');
        }

        req.session.pendingPayment = { total: amount, topup: true };
        req.session.save((err) => {
            if (err) console.debug('Failed to save session for pending topup:', err);
            return res.redirect('/payment');
        });
    }
    ,

    // POST /wallet/pay -> debit wallet and finalize order using pendingPayment
    pay(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = Number(req.session.user.id);
        let pendingSnapshot = req.session && req.session.pendingPayment ? { ...req.session.pendingPayment } : null;
        let amount = pendingSnapshot && pendingSnapshot.total ? Number(pendingSnapshot.total) : 0;
        if (!amount || amount <= 0) {
            const fallbackTotal = Number(req.body && req.body.total ? req.body.total : 0);
            const fallbackOriginal = Number(req.body && req.body.originalTotal ? req.body.originalTotal : fallbackTotal);
            const fallbackPoints = Math.max(0, Math.floor(Number(req.body && req.body.pointsToUse ? req.body.pointsToUse : 0)));
            if (fallbackTotal > 0) {
                req.session.pendingPayment = {
                    total: fallbackTotal,
                    originalTotal: fallbackOriginal,
                    pointsToUse: fallbackPoints
                };
                pendingSnapshot = { ...req.session.pendingPayment };
                amount = Number(fallbackTotal);
            }
        }
        if (!amount || amount <= 0) {
            req.flash('error', 'No pending payment to pay with wallet');
            return res.redirect('/checkout');
        }
        if (pendingSnapshot && pendingSnapshot.anomaly && pendingSnapshot.anomaly.flagged && !pendingSnapshot.anomaly.confirmed) {
            req.flash('error', 'Please confirm the high-value payment before proceeding.');
            return res.redirect('/payment');
        }

        Wallet.debit(userId, amount, { type: 'purchase', provider: 'wallet' }, (dErr) => {
            if (dErr) {
                console.error('Wallet.debit error:', dErr);
                req.flash('error', dErr.message || 'Insufficient wallet balance');
                return res.redirect('/payment');
            }

            // finalize order
            try {
                const OrderController = require('./OrderController');
                OrderController.finalizePaidOrder(req).then(result => {
                    const orderId = result && result.orderId ? result.orderId : null;
                    const Transaction = require('../models/Transaction');
                    const tx = {
                        order_id: orderId,
                        users_id: userId,
                        payment_provider: 'wallet',
                        provider_order_id: null,
                        provider_payer_id: null,
                        amount: amount,
                        currency: 'SGD',
                        status: 'Completed',
                        reason: 'Paid with wallet'
                    };

                    Transaction.create(tx, (txErr) => {
                        if (txErr) console.error('Failed to record wallet payment transaction:', txErr);
                        const pointsToUse = Math.max(0, Math.floor(Number(pendingSnapshot && pendingSnapshot.pointsToUse || 0)));
                        const discountedTotal = Number(pendingSnapshot && typeof pendingSnapshot.total !== 'undefined' ? pendingSnapshot.total : amount);
                        const pointsEarned = Math.max(0, Math.floor(discountedTotal));
                        User.deductLoyaltyPoints(userId, pointsToUse, (dErr) => {
                            if (dErr) console.error('User.deductLoyaltyPoints error:', dErr);
                            User.addLoyaltyPoints(userId, pointsEarned, (aErr) => {
                                if (aErr) console.error('User.addLoyaltyPoints error:', aErr);
                                return res.redirect(`/checkoutconfirm/${orderId}`);
                            });
                        });
                    });
                }).catch(e => {
                    console.error('Error finalizing order after wallet debit:', e);
                    req.flash('error', 'Payment succeeded but order creation failed');
                    return res.redirect('/checkout');
                });
            } catch (e) {
                console.error('Unexpected error in wallet pay flow:', e);
                req.flash('error', 'Payment succeeded but order creation failed');
                return res.redirect('/checkout');
            }
        });
    }
};

module.exports = WalletController;
