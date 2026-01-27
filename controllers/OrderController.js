const Cart = require('../models/Cart');
const Order = require('../models/Order');
const Review = require('../models/Review');
const db = require('../db'); // added to enrich items with product data
const Transaction = require('../models/Transaction');
const paypalService = require('../services/paypal');
const netsService = require('../services/nets');
const User = require('../models/User');

const OrderController = {
    // POST /checkoutconfirm -> create order from cart, insert items, clear cart, then render confirmation
    confirmCheckout(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = req.session.user.id;

        // Load cart items and snapshot to session.pendingPayment
        Cart.getAllByUser(userId, (err, cartItems) => {
            if (err) {
                console.error('Cart.getAllByUser error:', err);
                return res.status(500).send('Database error');
            }

            if (!cartItems || cartItems.length === 0) {
                return res.redirect('/cart');
            }

            const items = (cartItems || []).map(r => ({
                productId: Number(r.productId),
                quantity: Number(r.quantity),
                price: Number(r.price || 0)
            }));

            const total = items.reduce((sum, i) => sum + (Number(i.price) * Number(i.quantity)), 0);
            const wantsPoints = Boolean(req.body && (req.body.usePoints === '1' || req.body.usePoints === 'true' || req.body.usePoints === 'on'));
            const requestedPoints = Math.max(0, Math.floor(Number(req.body && req.body.pointsToUse || 0)));

            User.getLoyaltyPoints(userId, (pErr, points) => {
                if (pErr) console.error('User.getLoyaltyPoints error (checkout):', pErr);
                const loyaltyPoints = pErr ? 0 : Number(points || 0);
                const maxRedeem = Math.min(loyaltyPoints, Math.floor(Number(total || 0)));
                const pointsToUse = wantsPoints ? Math.min(requestedPoints || maxRedeem, maxRedeem) : 0;
                const discountedTotal = Number((Number(total || 0) - Number(pointsToUse || 0)).toFixed(2));

                // Store snapshot in session for payment flow
                req.session.pendingPayment = {
                    items,
                    total: discountedTotal,
                    originalTotal: Number(total || 0),
                    pointsToUse: pointsToUse
                };

                return res.redirect('/payment');
            });
        });
    },

    // GET /checkoutconfirm/:orderId -> load order + items and render final confirmation
    showCheckoutConfirm(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');

        const orderId = parseInt(req.params.orderId || req.params.id, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error:', err);
                return res.status(500).send('Database error');
            }
            if (!result) return res.status(404).send('Order not found');

            // Render using normalized shape from model
            const orderObj = result.order || {};
            const items = Array.isArray(result.items) ? result.items : [];
            const total = Number(orderObj.total_price || 0);
            const sessionPending = (req.session && req.session.pendingPayment) ? req.session.pendingPayment : null;
            const paidTotal = Number(sessionPending && typeof sessionPending.total !== 'undefined' ? sessionPending.total : total);
            const pointsUsed = Math.max(0, Math.floor(Number(sessionPending && sessionPending.pointsToUse || 0)));
            const originalTotal = Number(sessionPending && typeof sessionPending.originalTotal !== 'undefined' ? sessionPending.originalTotal : total);
            const pointsEarned = Math.max(0, Math.floor(paidTotal));

            // Enrich items with productName and image (if available)
            const enrichPromises = (items || []).map(it => new Promise(resolve => {
                const pid = Number(it.productId || it.product_id || it.productId);
                if (!pid) return resolve();
                db.query('SELECT productName, image FROM products WHERE id = ?', [pid], (qErr, rows) => {
                    if (!qErr && Array.isArray(rows) && rows[0]) {
                        it.productName = it.productName || rows[0].productName;
                        it.image = it.image || rows[0].image;
                    }
                    return resolve();
                });
            }));

            Promise.all(enrichPromises)
                .then(() => {
                    // Determine if the logged-in user has already reviewed this order
                    const userId = Number(req.session.user.id);
                    let reviewExists = false;

                    Review.existsForOrder(orderId, userId, (revErr, exists) => {
                        if (revErr) {
                            console.error('Review.existsForOrder error:', revErr);
                            reviewExists = false; // fail-safe
                        } else {
                            reviewExists = Boolean(exists);
                        }
                        User.getLoyaltyPoints(userId, (pErr, points) => {
                            if (pErr) console.error('User.getLoyaltyPoints error (checkoutconfirm):', pErr);
                            return res.render('checkoutconfirm', {
                                orderCompleted: true,
                                order: orderObj,
                                items: items,
                                total: total,
                                reviewExists: reviewExists,
                                user: req.session.user,
                            pointsEarned: pointsEarned,
                            loyaltyPoints: Number(points || 0),
                            originalTotal: originalTotal,
                            pointsUsed: pointsUsed,
                            paidTotal: paidTotal
                        });
                        });
                    });
                })
                .catch(enrichErr => {
                    console.error('Error enriching items for checkoutconfirm:', enrichErr);
                    // proceed even if enrichment failed
                    const userId = Number(req.session.user.id);
                    Review.existsForOrder(orderId, userId, (revErr, exists) => {
                        if (revErr) {
                            console.error('Review.existsForOrder error:', revErr);
                            reviewExists = false;
                        } else {
                            reviewExists = Boolean(exists);
                        }
                        User.getLoyaltyPoints(userId, (pErr, points) => {
                            if (pErr) console.error('User.getLoyaltyPoints error (checkoutconfirm):', pErr);
                            return res.render('checkoutconfirm', {
                                orderCompleted: true,
                                order: orderObj,
                                items: items,
                                total: total,
                                reviewExists: reviewExists,
                                user: req.session.user,
                            pointsEarned: pointsEarned,
                            loyaltyPoints: Number(points || 0),
                            originalTotal: originalTotal,
                            pointsUsed: pointsUsed,
                            paidTotal: paidTotal
                        });
                        });
                    });
                });
        });
    },

    // Admin: list all orders (unchanged)
    listOrders(req, res) {
        Order.getAll((err, rows) => {
            if (err) {
                console.error('Order.getAll error:', err);
                return res.status(500).send('Database error');
            }

            const orders = Array.isArray(rows) ? rows : [];
            if (orders.length === 0) return res.render('manageOrder', { orders: [], user: req.session.user });

            let pending = orders.length;
            orders.forEach(o => {
                // attach refund info from latest refund-related transaction (provider amount/status)
                Transaction.findLatestRefundForOrder(o.id, (txErr, txRow) => {
                    if (txErr) {
                        console.error('Transaction.findLatestRefundForOrder error for order', o.id, txErr);
                        o.refundReason = null;
                        o.refundProvider = null;
                        o.refundProviderAmount = null;
                        o.refundProviderStatus = null;
                    } else if (txRow) {
                        o.refundReason = txRow.reason || txRow.provider_payer_id || null;
                        o.refundProvider = txRow.payment_provider || null;
                        o.refundProviderAmount = Number(txRow.amount || 0);
                        o.refundProviderStatus = txRow.status || null;
                    } else {
                        o.refundReason = null;
                        o.refundProvider = null;
                        o.refundProviderAmount = null;
                        o.refundProviderStatus = null;
                    }

                    pending--;
                    if (pending === 0) {
                        return res.render('manageOrder', { orders: orders, user: req.session.user });
                    }
                });
            });
        });
    },

    // View single order (user or admin) — kept as-is but with ownership check for normal users
    viewOrder(req, res) {
        const orderIdParam = req.params.orderId || req.params.id;
        const orderId = parseInt(orderIdParam, 10);
        if (Number.isNaN(orderId)) {
            return res.status(400).send('Invalid order id');
        }

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error:', err);
                return res.status(500).send('Database error');
            }
            if (!result) return res.status(404).send('Order not found');

            // Determine order object and owner id
            const orderObj = result.order || result;
            const ownerId = Number(orderObj.userId ?? orderObj.users_id ?? 0);

            // If logged-in user is not the owner, deny access
            if (!req.session.user || ownerId !== Number(req.session.user.id)) {
                return res.status(403).send('Access denied');
            }

            // order may already be normalized by model as { order, items }
            res.render('invoice', { order: orderObj, items: result.items || [], user: req.session.user });
        });
    },

    // New admin view: show an order without ownership check
    viewOrderAdmin(req, res) {
        const orderIdParam = req.params.id;
        const orderId = parseInt(orderIdParam, 10);
        if (Number.isNaN(orderId)) {
            return res.status(400).send('Invalid order id');
        }

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error (admin view):', err);
                return res.status(500).send('Database error');
            }
            if (!result) {
                return res.status(404).send('Order not found');
            }

            // Render invoice without ownership checks
            return res.render('invoice', { order: result.order, items: result.items || [], user: req.session.user });
        });
    },

    // Admin: update order status (unchanged behavior)
    updateStatus(req, res) {
        // require authenticated admin user
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const user = req.session.user;
        const isAdmin = Boolean(user.isAdmin || user.is_admin || user.role === 'admin' || user.username === 'admin');
        if (!isAdmin) return res.status(403).send('Forbidden');

        const orderId = parseInt(req.params.id, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        const status = (req.body.status || '').trim();
        const allowed = ['Pending', 'In-Progress', 'Completed'];
        if (!allowed.includes(status)) return res.status(400).send('Invalid status');

        Order.updateStatus(orderId, status, (err) => {
            if (err) {
                console.error('Order.updateStatus error:', err);
                return res.status(500).send('Database error');
            }
            return res.redirect('/manageOrders');
        });
    },

    // List orders for the logged-in user (uses getByUserId)
    listUserOrders(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = req.session.user.id;

        Order.getByUserId(userId, (err, rows) => {
            if (err) {
                console.error('Order.getByUserId error:', err);
                return res.status(500).send('Database error');
            }

            const orders = Array.isArray(rows) ? rows : [];

            // Normalize refund fields from DB columns to camelCase used in views
            orders.forEach(o => {
                o.refundRequested = Boolean(o.refund_requested || o.refundRequested);
                o.refundApproved = Boolean(o.refund_approved || o.refundApproved);
                o.refundAmount = Number(o.refund_amount || o.refundAmount || 0);
                // also respect any pending refund marked in session (immediate UX)
                try {
                    if (req.session && Array.isArray(req.session.pendingRefunds) && req.session.pendingRefunds.includes(Number(o.id))) {
                        o.refundRequested = true;
                    }
                } catch (e) {}
            });

            // If no orders, render immediately
            if (orders.length === 0) {
                return res.render('order_history', { orders: [], user: req.session.user });
            }

            // For each order, determine if the logged-in user has reviewed it
            let pending = orders.length;
            orders.forEach(o => {
                const oid = Number(o.id);
                Review.existsForOrder(oid, userId, (revErr, exists) => {
                    if (revErr) {
                        console.error('Review.existsForOrder error for order', oid, revErr);
                        o.reviewExists = false;
                    } else {
                        o.reviewExists = Boolean(exists);
                    }

                    // If refundRequested not set by DB, check transactions for a refund_request
                    if (!o.refundRequested) {
                        Transaction.findLatestByOrder(oid, 'refund_request', (txErr, txRow) => {
                            if (!txErr && txRow) o.refundRequested = true;
                            pending--;
                            if (pending === 0) {
                                // filter out orders that have a refund requested
                                const visible = orders.filter(rr => !rr.refundRequested);
                                return res.render('order_history', { orders: visible, user: req.session.user });
                            }
                        });
                    } else {
                        pending--;
                        if (pending === 0) {
                            const visible = orders.filter(rr => !rr.refundRequested);
                            return res.render('order_history', { orders: visible, user: req.session.user });
                        }
                    }
                });
            });
        });
    },

    // orderHistory (alias)
    orderHistory(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = req.session.user.id;

        Order.getByUserId(userId, (err, rows) => {
            if (err) {
                console.error('orderHistory error:', err);
                return res.status(500).send('Database error');
            }

            const orders = Array.isArray(rows) ? rows : [];
            orders.forEach(o => {
                o.refundRequested = Boolean(o.refund_requested || o.refundRequested);
                o.refundApproved = Boolean(o.refund_approved || o.refundApproved);
                o.refundAmount = Number(o.refund_amount || o.refundAmount || 0);
                try {
                    if (req.session && Array.isArray(req.session.pendingRefunds) && req.session.pendingRefunds.includes(Number(o.id))) {
                        o.refundRequested = true;
                    }
                } catch (e) {}
            });

            if (orders.length === 0) {
                return res.render('order_history', { orders: [], user: req.session.user });
            }

            let pending = orders.length;
            orders.forEach(o => {
                const oid = Number(o.id);
                Review.existsForOrder(oid, userId, (revErr, exists) => {
                    if (revErr) {
                        console.error('Review.existsForOrder error for order', oid, revErr);
                        o.reviewExists = false;
                    } else {
                        o.reviewExists = Boolean(exists);
                    }

                    // If refundRequested not set by DB, check transactions for a refund_request
                    if (!o.refundRequested) {
                        Transaction.findLatestByOrder(oid, 'refund_request', (txErr, txRow) => {
                            if (!txErr && txRow) o.refundRequested = true;
                            pending--;
                            if (pending === 0) {
                                const visible = orders.filter(rr => !rr.refundRequested);
                                return res.render('order_history', { orders: visible, user: req.session.user });
                            }
                        });
                    } else {
                        pending--;
                        if (pending === 0) {
                            const visible = orders.filter(rr => !rr.refundRequested);
                            return res.render('order_history', { orders: visible, user: req.session.user });
                        }
                    }
                });
            });
            });
        },

    // List refund requests for the logged-in user
    refundsList(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = Number(req.session.user.id);
        // Query transactions for this user where payment_provider is 'refund_request'
        const txSql = `SELECT t.*, o.total_price, o.order_date, o.status as order_status FROM transactions t LEFT JOIN orders o ON t.order_id = o.id WHERE t.users_id = ? AND t.payment_provider = 'refund_request' ORDER BY t.id DESC`;

        db.query(txSql, [userId], (err, rows) => {
            if (err) {
                console.error('Failed to fetch refund transactions for user:', err);
                req.flash('error', 'Unable to load refund requests');
                return res.redirect('/order_history');
            }

            const refunds = (rows || []).map(r => ({
                id: r.id,
                order_id: r.order_id,
                amount: Number(r.amount || 0),
                status: r.status || 'Requested',
                reason: r.reason || r.provider_payer_id || null,
                created_at: r.created_at || r.createdAt || null,
                order_total: Number(r.total_price || 0),
                order_date: r.order_date,
                order_status: r.order_status
            }));

            // Also include orders that have refund_requested flag set but no corresponding refund_request transaction
            const ordersSql = `SELECT id as order_id, total_price, order_date, status as order_status FROM orders WHERE users_id = ? AND refund_requested = 1 ORDER BY id DESC`;
            db.query(ordersSql, [userId], (oErr, oRows) => {
                if (oErr) {
                    console.error('Failed to fetch orders with refund_requested flag:', oErr);
                    // still render what we have from transactions
                    return res.render('refund_orders', { refunds: refunds, user: req.session.user });
                }

                const txOrderIds = new Set((rows || []).map(r => Number(r.order_id)));
                (oRows || []).forEach(or => {
                    if (!txOrderIds.has(Number(or.order_id))) {
                        refunds.push({
                            id: null,
                            order_id: or.order_id,
                            amount: Number(or.total_price || 0),
                            status: 'Requested',
                            reason: null,
                            created_at: null,
                            order_total: Number(or.total_price || 0),
                            order_date: or.order_date,
                            order_status: or.order_status
                        });
                    }
                });

                // Sort refunds by order_id or created_at descending (keep transactions first)
                refunds.sort((a, b) => {
                    const aKey = a.created_at ? new Date(a.created_at).getTime() : (a.order_id || 0);
                    const bKey = b.created_at ? new Date(b.created_at).getTime() : (b.order_id || 0);
                    return bKey - aKey;
                });

                return res.render('refund_orders', { refunds: refunds, user: req.session.user });
            });
        });
    },

    // User: request a refund for an order
    requestRefund(req, res) {
        if (!req.session.user) {
            req.flash('error', 'Please log in to request a refund');
            return res.redirect('/login');
        }
        const userId = Number(req.session.user.id);
        const orderId = parseInt(req.params.id || req.params.orderId, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        // Accept either a free-text `reason` (from textarea) or a selected `reasonType` from the dropdown.
        // Map known reasonType values to human-readable text when textarea is empty.
        const rawReason = (req.body && req.body.reason) ? String(req.body.reason).trim() : null;
        const reasonType = (req.body && req.body.reasonType) ? String(req.body.reasonType).trim() : null;
        let reason = rawReason || null;
        if (!reason && reasonType) {
            const map = { faulty: 'Product was faulty', wrong: 'Wrong item delivered', packing: 'Packing issue' };
            reason = map[reasonType] || (reasonType === 'other' ? null : reasonType);
        }

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error (requestRefund):', err);
                req.flash('error', 'Database error');
                return res.redirect('/order_history');
            }
            if (!result) {
                req.flash('error', 'Order not found');
                return res.redirect('/order_history');
            }

            const orderObj = result.order || {};
            if (Number(orderObj.userId) !== userId) {
                req.flash('error', 'Forbidden');
                return res.redirect('/order_history');
            }

            // Only allow refund requests for completed orders that are not already requested
            if (orderObj.status !== 'Completed') {
                req.flash('error', 'Refunds can only be requested for completed orders');
                return res.redirect('/order_history');
            }
            if (orderObj.refundRequested) {
                req.flash('error', 'Refund already requested');
                return res.redirect('/order_history');
            }

            const amount = Number(orderObj.total_price || 0);

            // If this is a GET render, show the form (pass items so user can choose which product)
            if (req.method === 'GET') {
                return res.render('request_refund', { order: orderObj, items: result.items || [], user: req.session.user });
            }

            // Compute refund amount: prefer selected item price when provided, otherwise if single-item order use that, else fall back to order total
            let computedAmount = Number(orderObj.total_price || 0);
            try {
                const idx = (req.body && (req.body.itemIndex || req.body.itemIndex === 0)) ? Number(req.body.itemIndex) : null;
                if (Array.isArray(result.items) && result.items.length > 0) {
                    if (idx !== null && !Number.isNaN(idx) && result.items[idx]) {
                        const it = result.items[idx];
                        computedAmount = Number(it.priceEach || it.price || 0) * (Number(it.quantity || 1));
                    } else if (result.items.length === 1) {
                        const it = result.items[0];
                        computedAmount = Number(it.priceEach || it.price || 0) * (Number(it.quantity || 1));
                    }
                }
            } catch (e) {
                computedAmount = Number(orderObj.total_price || 0);
            }

            // Try to mark refund on orders table; if that fails (missing columns), fall back to recording a refund request in transactions
            Order.requestRefund(orderId, computedAmount, (rqErr) => {
                if (rqErr) {
                    console.error('Order.requestRefund error:', rqErr);

                    // Fallback: create a transaction row to represent the refund request
                    const tx = {
                        order_id: orderId,
                        users_id: userId,
                        payment_provider: 'refund_request',
                        provider_order_id: null,
                        provider_payer_id: reason || null,
                        amount: computedAmount || 0,
                        currency: 'SGD',
                        status: 'Requested',
                        reason: reason || null
                    };

                    // helper to ensure a transaction row exists, with a DB-level fallback
                    const ensureTx = (txObj, cb) => {
                        Transaction.create(txObj, (txErr) => {
                            if (!txErr) return cb(null);
                            console.error('Transaction.create failed, attempting raw INSERT fallback:', txErr && (txErr.message || txErr));
                            // fallback legacy insert without `reason` (for older schemas)
                            const legacySql = `INSERT INTO transactions (order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                            // Some schemas may disallow NULL for provider ids; use empty string fallback to avoid NOT NULL errors
                            const legacyParams = [
                                txObj.order_id || null,
                                txObj.users_id || null,
                                txObj.payment_provider || null,
                                (txObj.provider_order_id == null) ? '' : txObj.provider_order_id,
                                (txObj.provider_payer_id == null) ? '' : txObj.provider_payer_id,
                                txObj.amount || 0,
                                txObj.currency || 'SGD',
                                txObj.status || 'Pending'
                            ];
                            db.query(legacySql, legacyParams, (legacyErr) => {
                                if (legacyErr) return cb(legacyErr);
                                return cb(null);
                            });
                        });
                    };

                    ensureTx(tx, (ensureErr) => {
                        if (ensureErr) {
                            console.error('Failed to record fallback refund request transaction (both create and raw insert failed):', ensureErr);
                            req.flash('error', 'Failed to request refund');
                            return res.redirect('/order/' + orderId + '/refund-submitted');
                        }

                        // Keep an immediate session marker so order history reflects the request right away
                        try {
                            req.session.pendingRefunds = req.session.pendingRefunds || [];
                            if (!req.session.pendingRefunds.includes(orderId)) req.session.pendingRefunds.push(orderId);
                            // ensure session is saved before redirecting / rendering other pages
                            req.session.save((saveErr) => {
                                if (saveErr) console.debug('Failed to save session pendingRefunds:', saveErr);
                                // Attempt to mark order.refund_requested if column exists
                                try {
                                    // First set refund_requested; some schemas may not have refund_amount
                                    db.query('UPDATE orders SET refund_requested = 1 WHERE id = ?', [orderId], (uErr) => {
                                        if (uErr) console.debug('Could not update orders.refund_requested (may not exist):', uErr.message || uErr);
                                        // Try to set refund_amount separately; ignore missing-column errors
                                        if (!uErr) {
                                            db.query('UPDATE orders SET refund_amount = ? WHERE id = ?', [amount || 0, orderId], (amtErr) => {
                                                if (amtErr) {
                                                    const isMissing = (amtErr && (amtErr.code === 'ER_BAD_FIELD_ERROR' || (amtErr.message && amtErr.message.toLowerCase().includes('unknown column'))));
                                                    if (isMissing) console.debug('orders.refund_amount does not exist, skipping amount update');
                                                    else console.debug('Failed to update refund_amount:', amtErr);
                                                }
                                                req.flash('success', 'Refund request submitted');
                                                return res.redirect('/order/' + orderId + '/refund-submitted');
                                            });
                                        } else {
                                            req.flash('success', 'Refund request submitted');
                                            return res.redirect('/order/' + orderId + '/refund-submitted');
                                        }
                                    });
                                } catch (e) {
                                    req.flash('success', 'Refund request submitted');
                                    return res.redirect('/order/' + orderId + '/refund-submitted');
                                }
                            });
                        } catch (e) {
                            // fallback: proceed without session save
                            try {
                                db.query('UPDATE orders SET refund_requested = 1 WHERE id = ?', [orderId], (uErr) => {
                                    if (uErr) console.debug('Could not update orders.refund_requested (may not exist):', uErr.message || uErr);
                                    if (!uErr) {
                                        db.query('UPDATE orders SET refund_amount = ? WHERE id = ?', [amount || 0, orderId], (amtErr) => {
                                            if (amtErr) {
                                                const isMissing = (amtErr && (amtErr.code === 'ER_BAD_FIELD_ERROR' || (amtErr.message && amtErr.message.toLowerCase().includes('unknown column'))));
                                                if (isMissing) console.debug('orders.refund_amount does not exist, skipping amount update');
                                                else console.debug('Failed to update refund_amount:', amtErr);
                                            }
                                            req.flash('success', 'Refund request submitted');
                                            return res.redirect('/order/' + orderId + '/refund-submitted');
                                        });
                                    } else {
                                        req.flash('success', 'Refund request submitted');
                                        return res.redirect('/order/' + orderId + '/refund-submitted');
                                    }
                                });
                            } catch (ee) {
                                req.flash('success', 'Refund request submitted');
                                return res.redirect('/order/' + orderId + '/refund-submitted');
                            }
                        }
                    });
                    return;
                }

                // If marking the order succeeded, optionally create a transactions row to record the request
                const reqTx = {
                    order_id: orderId,
                    users_id: userId,
                    payment_provider: 'refund_request',
                    provider_order_id: null,
                    provider_payer_id: reason || null,
                    amount: computedAmount || 0,
                    currency: 'SGD',
                    status: 'Requested',
                    reason: reason || null
                };

                const ensureTx2 = (txObj, cb) => {
                    Transaction.create(txObj, (txErr) => {
                        if (!txErr) return cb(null);
                        console.error('Transaction.create failed, attempting raw INSERT fallback:', txErr && (txErr.message || txErr));
                        const legacySql = `INSERT INTO transactions (order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                        const legacyParams = [txObj.order_id || null, txObj.users_id || null, txObj.payment_provider || null, txObj.provider_order_id || null, txObj.provider_payer_id || null, txObj.amount || 0, txObj.currency || 'SGD', txObj.status || 'Pending'];
                        db.query(legacySql, legacyParams, (legacyErr) => {
                            if (legacyErr) return cb(legacyErr);
                            return cb(null);
                        });
                    });
                };

                ensureTx2(reqTx, (errEns) => {
                    if (errEns) {
                        console.error('Failed to record refund request transaction (both create and raw insert failed):', errEns);
                        req.flash('error', 'Refund requested but failed to record details');
                    } else {
                        console.log('Refund request transaction created for order', orderId);
                        // mark in session so order history hides immediately
                        try {
                            req.session.pendingRefunds = req.session.pendingRefunds || [];
                            if (!req.session.pendingRefunds.includes(orderId)) req.session.pendingRefunds.push(orderId);
                            req.session.save((saveErr) => {
                                if (saveErr) console.debug('Failed to save session pendingRefunds:', saveErr);
                                // Try to set orders.refund_requested if present and then refund_amount separately
                                try {
                                    db.query('UPDATE orders SET refund_requested = 1 WHERE id = ?', [orderId], (uErr2) => {
                                        if (uErr2) console.debug('Could not update orders.refund_requested (may not exist):', uErr2.message || uErr2);
                                        // attempt to update amount separately and tolerate missing-column errors
                                        db.query('UPDATE orders SET refund_amount = ? WHERE id = ?', [amount || 0, orderId], (amtErr) => {
                                            if (amtErr) {
                                                const isMissing = (amtErr && (amtErr.code === 'ER_BAD_FIELD_ERROR' || (amtErr.message && amtErr.message.toLowerCase().includes('unknown column'))));
                                                if (isMissing) console.debug('orders.refund_amount does not exist, skipping amount update');
                                                else console.debug('Failed to update refund_amount:', amtErr);
                                            }
                                            req.flash('success', 'Refund request submitted');
                                            return res.redirect('/order/' + orderId + '/refund-submitted');
                                        });
                                    });
                                } catch (e) {
                                    req.flash('success', 'Refund request submitted');
                                    return res.redirect('/order/' + orderId + '/refund-submitted');
                                }
                            });
                        } catch (e) {
                            try {
                                db.query('UPDATE orders SET refund_requested = 1 WHERE id = ?', [orderId], (uErr2) => {
                                    if (uErr2) console.debug('Could not update orders.refund_requested (may not exist):', uErr2.message || uErr2);
                                    db.query('UPDATE orders SET refund_amount = ? WHERE id = ?', [amount || 0, orderId], (amtErr) => {
                                        if (amtErr) {
                                            const isMissing = (amtErr && (amtErr.code === 'ER_BAD_FIELD_ERROR' || (amtErr.message && amtErr.message.toLowerCase().includes('unknown column'))));
                                            if (isMissing) console.debug('orders.refund_amount does not exist, skipping amount update');
                                            else console.debug('Failed to update refund_amount:', amtErr);
                                        }
                                        req.flash('success', 'Refund request submitted');
                                        return res.redirect('/order/' + orderId + '/refund-submitted');
                                    });
                                });
                            } catch (e) {
                                req.flash('success', 'Refund request submitted');
                                return res.redirect('/order/' + orderId + '/refund-submitted');
                            }
                        }
                    }
                });
            });
        });
    },

    // Show refund submitted confirmation page
    refundSubmitted(req, res) {
        if (!req.session.user) {
            req.flash('error', 'Please log in');
            return res.redirect('/login');
        }
        const orderId = parseInt(req.params.id || req.params.orderId, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error (refundSubmitted):', err);
                req.flash('error', 'Database error');
                return res.redirect('/order_history');
            }
            if (!result) {
                req.flash('error', 'Order not found');
                return res.redirect('/order_history');
            }

            const orderObj = result.order || {};
            // If order doesn't show refundRequested, try checking transactions
            if (!orderObj.refundRequested) {
                Transaction.findLatestByOrder(orderId, 'refund_request', (txErr, txRow) => {
                    if (!txErr && txRow) orderObj.refundRequested = true;
                    return res.render('refund_submitted', { order: orderObj, user: req.session.user });
                });
            } else {
                return res.render('refund_submitted', { order: orderObj, user: req.session.user });
            }
        });
    },

    // User: initiate payment for an existing (unpaid) order
    payExistingOrder(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const userId = Number(req.session.user.id);
        const orderId = parseInt(req.params.id || req.params.orderId, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');

        Order.getById(orderId, (err, result) => {
            if (err) {
                console.error('Order.getById error (payExistingOrder):', err);
                return res.status(500).send('Database error');
            }
            if (!result) return res.status(404).send('Order not found');

            const orderObj = result.order || {};
            if (Number(orderObj.userId) !== userId) return res.status(403).send('Forbidden');

            if (orderObj.status === 'Completed') {
                req.flash('error', 'Order is already completed');
                return res.redirect('/order_history');
            }

            // Prepare pendingPayment in session to reuse existing order id on payment completion
            try {
                req.session.pendingPayment = {
                    total: Number(orderObj.total_price || 0),
                    items: (result.items || []).map(it => ({ productName: it.productName, quantity: it.quantity, price: it.priceEach })),
                    repayOrderId: orderId
                };
            } catch (e) {
                req.session.pendingPayment = { total: Number(orderObj.total_price || 0), repayOrderId: orderId };
            }

            return res.redirect('/payment');
        });
    },

    // Admin: approve a refund for an order
    approveRefund(req, res) {
        if (!req.session.user) return res.status(401).send('Unauthorized');
        const user = req.session.user;
        const isAdmin = Boolean(user.isAdmin || user.is_admin || user.role === 'admin' || user.username === 'admin');
        if (!isAdmin) return res.status(403).send('Forbidden');

        const orderId = parseInt(req.params.id, 10);
        if (Number.isNaN(orderId)) return res.status(400).send('Invalid order id');
        // First, fetch the refund request reason (if any) so we can include it in refund transactions
        Transaction.findLatestByOrder(orderId, 'refund_request', (rErr, rRow) => {
            if (rErr) console.error('Transaction.findLatestByOrder (refund_request) error:', rErr);
            const refundReason = (rRow && (rRow.reason || rRow.provider_payer_id)) || null;

            // Helper for manual fallback refund record + approve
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
                    Order.approveRefund(orderId, (apErr4) => {
                        if (apErr4) {
                            console.error('Order.approveRefund error (manual):', apErr4);
                            return res.status(500).send('Failed to approve refund');
                        }
                        return res.redirect('/manageOrders');
                    });
                });
            };

            // First try PayPal, then NETS, then manual fallback
            Transaction.findLatestByOrder(orderId, 'paypal', (txErr, txRow) => {
                if (txErr) {
                    console.error('Transaction.findLatestByOrder (paypal) error:', txErr);
                    // proceed to check NETS
                }

                if (txRow && txRow.provider_order_id) {
                    const captureId = txRow.provider_order_id;
                    const amount = txRow.amount || 0;

                    paypalService.refundCapture(captureId, amount)
                        .then(refundRes => {
                            const refundId = (refundRes && (refundRes.id || refundRes.refund_id)) || null;
                            const status = (refundRes && (refundRes.status || (refundRes.status_code ? refundRes.status_code : null))) || 'Refunded';

                            const refundTx = {
                                order_id: orderId,
                                users_id: req.session.user.id,
                                payment_provider: 'paypal',
                                provider_order_id: refundId,
                                provider_payer_id: null,
                                amount: amount,
                                currency: (refundRes && refundRes.currency) || 'SGD',
                                status: status,
                                reason: null
                            };

                            Transaction.create(refundTx, (createErr) => {
                                if (createErr) console.error('Failed to record refund transaction:', createErr);

                                const providerConfirmed = refundRes && (refundRes.status === 'COMPLETED' || refundRes.status === 'COMPLETED' || refundId);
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
                            // Try NETS before falling back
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
                                                reason: null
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

                // If no PayPal tx found, try NETS directly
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
                                    reason: null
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
    },

    // Helper to finalize an order for API flows (e.g., PayPal capture)
    // Returns a Promise that resolves with { orderId, total }
    finalizeOrder(req) {
        return new Promise((resolve, reject) => {
            if (!req.session.user) return reject(new Error('Unauthorized'));
            const userId = req.session.user.id;

            // Load cart items
            Cart.getAllByUser(userId, (err, cartItems) => {
                if (err) return reject(err);

                if (!cartItems || cartItems.length === 0) {
                    return reject(new Error('Cart is empty'));
                }

                const orderItems = cartItems.map(it => ({
                    productId: Number(it.productId),
                    quantity: Number(it.quantity),
                    priceEach: Number(it.price)
                }));

                Order.createOrder(userId, orderItems, (createErr, maybeOrderId, maybeTotal) => {
                    if (createErr) return reject(createErr);

                    let orderId = null;
                    if (typeof maybeOrderId === 'number') {
                        orderId = maybeOrderId;
                    } else if (maybeOrderId && typeof maybeOrderId === 'object') {
                        orderId = maybeOrderId.insertId || maybeOrderId.orderId || maybeOrderId.id || null;
                    } else if (typeof maybeTotal === 'number' && !maybeOrderId) {
                        orderId = maybeTotal;
                    }

                    if (!orderId) return reject(new Error('Failed to create order'));

                    // Optionally update status
                    Order.updateStatus(orderId, 'Completed', (updErr) => {
                        if (updErr) console.error('Order.updateStatus error after createOrder (finalizeOrder):', updErr);

                        // Clear cart then resolve
                        Cart.clearByUser(userId, (clearErr) => {
                            if (clearErr) console.error('Cart.clearByUser error after finalizeOrder:', clearErr);

                            // Clear any pendingPayment in session if present
                            try { delete req.session.pendingPayment; } catch (e) {}

                            const total = Number(maybeTotal || 0);
                            return resolve({ orderId, total });
                        });
                    });
                });
            });
        });
    },

    // Called after successful external payment (PayPal, NETS)
    // Creates the order in DB, clears cart and pendingPayment, and returns { orderId, total }
    finalizePaidOrder(req) {
        // Reuse existing finalizeOrder helper to avoid duplication
        return this.finalizeOrder(req);
    },

};

module.exports = OrderController;
