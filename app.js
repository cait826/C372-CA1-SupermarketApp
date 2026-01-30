require('dotenv').config();
const express = require('express');
const session = require('express-session');
const flash = require('connect-flash');
const multer = require('multer');
const axios = require('axios');
const app = express();
const connection = require('./db');

// Import MVC controllers & models
const productController = require('./controllers/ProductController');
const userController = require('./controllers/UserController');
const Product = require('./models/Product');
const User = require('./models/User');
const Order = require('./models/Order');
const Cart = require('./models/Cart');
const cartController = require('./controllers/CartController');
const orderController = require('./controllers/OrderController');
const ReviewController = require('./controllers/ReviewController');
const FavoriteController = require('./controllers/FavoriteController');
const paypal = require('./services/paypal');
const nets = require('./services/nets');
const Transaction = require('./models/Transaction');
const paymentController = require('./controllers/PaymentController');
const walletController = require('./controllers/WalletController');

// Set up multer for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'public/images');
    },
    filename: (req, file, cb) => {
        cb(null, file.originalname);
    }
});
const upload = multer({ storage: storage });

// Set up view engine and middleware
app.set('view engine', 'ejs');
app.use(express.static('public'));
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// Session middleware
app.use(session({
    secret: 'secret',
    resave: false,
    saveUninitialized: true,
    cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 }
}));
app.use((req, res, next) => {
    res.locals.user = req.session.user || null;
    next();
});

app.use(flash());

// Middleware to check if user is logged in
const checkAuthenticated = (req, res, next) => {
    if (req.session.user) {
        return next();
    } else {
        req.flash('error', 'Please log in to view this resource');
        res.redirect('/login');
    }
};

// Expose flash messages to all views
app.use((req, res, next) => {
    res.locals.success = req.flash('success') || [];
    res.locals.error = req.flash('error') || [];
    next();
});

// Middleware to check if user is admin
const checkAdmin = (req, res, next) => {
    if (req.session.user && req.session.user.role === 'admin') {
        return next();
    } else {
        req.flash('error', 'Access denied');
        res.redirect('/login');
    }
};

// Middleware for form validation
const validateRegistration = (req, res, next) => {
    const { username, email, password, address, contact, role } = req.body;

    if (!username || !email || !password || !address || !contact || !role) {
        return res.status(400).send('All fields are required.');
    }

    if (password.length < 6) {
        req.flash('error', 'Password should be at least 6 or more characters long');
        req.flash('formData', req.body);
        return res.redirect('/register');
    }
    next();
};

// -----------------------
// --- PUBLIC ROUTES ---
// -----------------------

// Home
app.get('/', (req, res) => {
    res.render('index', { user: req.session.user });
});

// Registration & Login
app.get('/register', (req, res) => {
    res.render('register', { messages: req.flash('error'), formData: req.flash('formData')[0] });
});

app.post('/register', validateRegistration, (req, res) => {
    const { username, email, password, address, contact, role } = req.body;

    const sql = 'INSERT INTO users (username, email, password, address, contact, role) VALUES (?, ?, SHA1(?), ?, ?, ?)';
    connection.query(sql, [username, email, password, address, contact, role], (err, result) => {
        if (err) {
            throw err;
        }
        // Auto-login the new user and redirect to user dashboard
        try {
            const newUser = { id: result.insertId, username: username, email: email, role: role };
            req.session.user = newUser;
        } catch (e) {}
        req.flash('success', 'Registration successful! Welcome.');
        if (role === 'admin') return res.redirect('/admin');
        return res.redirect('/user-dashboard');
    });
});

app.get('/login', (req, res) => {
    res.render('login', { messages: req.flash('success'), errors: req.flash('error') });
});

app.post('/login', (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        req.flash('error', 'All fields are required.');
        return res.redirect('/login');
    }

    const sql = 'SELECT * FROM users WHERE email = ? AND password = SHA1(?)';
    connection.query(sql, [email, password], (err, results) => {
        if (err) {
            throw err;
        }

        if (results.length > 0) {
            req.session.user = results[0];
            req.flash('success', 'Login successful!');
            if (req.session.user.role == 'admin') return res.redirect('/admin');
            return res.redirect('/user-dashboard');
        } else {
            req.flash('error', 'Invalid email or password.');
            res.redirect('/login');
        }
    });
});

// User dashboard
app.get('/user-dashboard', checkAuthenticated, (req, res) => {
    // Include wallet balance for the dashboard if Wallet model is available
    try {
        const Wallet = require('./models/Wallet');
        Wallet.getBalance(Number(req.session.user.id), (wErr, balance) => {
            if (wErr) {
                console.error('Wallet.getBalance error (dashboard):', wErr);
            }
            User.getLoyaltyPoints(Number(req.session.user.id), (pErr, points) => {
                if (pErr) console.error('User.getLoyaltyPoints error (dashboard):', pErr);
                return res.render('user_dashboard', {

                    user: req.session.user,
                    walletBalance: Number((wErr ? 0 : balance) || 0).toFixed(2),
                    loyaltyPoints: Number(points || 0)
                });
            });
        });
    } catch (e) {
        console.debug('Wallet model not available for dashboard:', e);
        User.getLoyaltyPoints(Number(req.session.user.id), (pErr, points) => {
            if (pErr) console.error('User.getLoyaltyPoints error (dashboard):', pErr);
            return res.render('user_dashboard', { user: req.session.user, walletBalance: 0, loyaltyPoints: Number(points || 0) });
        });
    }
});

// User order history
app.get('/order_history', checkAuthenticated, orderController.orderHistory);

// Invoice (user or admin)
app.get('/invoice/:id', checkAuthenticated, (req, res, next) => {
    if (req.session.user && req.session.user.role === 'admin') {
        return orderController.viewOrderAdmin(req, res, next);
    }
    return orderController.viewOrder(req, res, next);
});

// Admin dashboard
app.get('/admin', checkAuthenticated, checkAdmin, (req, res) => {
    res.render('admin', { user: req.session.user });
});

// Admin: add product form + submit
app.get('/addProduct', checkAuthenticated, checkAdmin, userController.addProductForm);
app.post('/addProduct', checkAuthenticated, checkAdmin, upload.single('image'), userController.addProduct);

// Admin: inventory & product management
app.get('/inventory', checkAuthenticated, checkAdmin, userController.inventory);
app.get('/updateProduct/:id', checkAuthenticated, checkAdmin, productController.updateForm);
app.post('/updateProduct/:id', checkAuthenticated, checkAdmin, upload.single('image'), productController.update);
app.get('/deleteProduct/:id', checkAuthenticated, checkAdmin, productController.delete);

// -----------------------------
// --- USER SHOPPING ROUTES ---
// -----------------------------

// Shopping listing & product details
app.get('/shopping', checkAuthenticated, productController.list);
app.get('/product/:id', checkAuthenticated, productController.getById);
app.get('/products/search', checkAuthenticated, productController.search);
app.get('/products', checkAuthenticated, productController.filterByCategory);

// Cart & review flow
app.post('/add-to-cart/:id', checkAuthenticated, cartController.add);
app.get('/cart', checkAuthenticated, cartController.viewCart);
app.post('/cart/update/:id', checkAuthenticated, cartController.updateQuantity);
app.post('/cart/remove/:id', checkAuthenticated, cartController.removeItem);
app.get('/cart/clear', checkAuthenticated, cartController.clearCart);

// Read-only review page (before final checkout)
app.get('/reviewcart', checkAuthenticated, cartController.reviewCart);

// Checkout preview (read-only) - user confirms to create order
app.get('/checkout', checkAuthenticated, cartController.checkoutPage);

// Finalize checkout -> create order, insert order_items, clear cart, then redirect to confirmation
app.post('/checkoutconfirm', checkAuthenticated, orderController.confirmCheckout);

// Confirmation page showing saved order
app.get('/checkoutconfirm/:orderId', checkAuthenticated, orderController.showCheckoutConfirm);

// Refunds: user refund history
app.get('/refunds', checkAuthenticated, orderController.refundsList);

// Request refund form / submit
app.get('/order/:id/request-refund', checkAuthenticated, orderController.requestRefund);
app.post('/order/:id/request-refund', checkAuthenticated, orderController.requestRefund);

// Refund submitted confirmation
app.get('/order/:id/refund-submitted', checkAuthenticated, orderController.refundSubmitted);

// Pay existing (unpaid) order
app.post('/order/:id/pay', checkAuthenticated, orderController.payExistingOrder);

// Admin: debug refund status for a specific order
app.get('/admin/debug/refund/:id', checkAuthenticated, checkAdmin, orderController.debugRefundStatus);

// Payment selection page
app.get('/payment', checkAuthenticated, (req, res) => {
    if (!req.session.pendingPayment) {
        req.flash('error', 'No pending payment found');
        return res.redirect('/checkout');
    }

    const total = Number(req.session.pendingPayment.total || 0);
    const originalTotal = Number(req.session.pendingPayment.originalTotal || total);
    const pointsToUse = Number(req.session.pendingPayment.pointsToUse || 0);
    const pending = req.session.pendingPayment || {};
    const isTopup = Boolean(pending.topup);

    const computeAnomaly = (callback) => {
        if (isTopup || total <= 0) return callback(null);
        Transaction.getRecentPaymentStats(Number(req.session.user.id), 5, (sErr, stats) => {
            if (sErr) {
                console.error('Transaction.getRecentPaymentStats error (payment):', sErr);
                return callback(null);
            }

            const avg = Number(stats.avg || 0);
            const count = Number(stats.count || 0);
            const max = Number(stats.max || 0);
            const ratio = avg > 0 ? Number((total / avg).toFixed(2)) : null;
            const ratioThreshold = 2.5;
            const minAmount = 30;

            let flagged = false;
            let reason = null;

            if (count >= 3 && avg >= 10 && total >= minAmount && ratio !== null && ratio >= ratioThreshold) {
                flagged = true;
                reason = 'This is significantly higher than your usual spend.';
            } else if (count < 3 && total >= minAmount) {
                flagged = true;
                reason = 'This is a high-value payment for a new profile.';
            } else if (count >= 1 && max > 0 && total >= (max * 2) && total >= minAmount) {
                flagged = true;
                reason = 'This is much higher than your previous highest payment.';
            }

            const prev = pending.anomaly || null;
            const sameTotal = prev && Number(prev.total || 0) === total;
            const confirmed = Boolean(prev && prev.confirmed && sameTotal);

            const anomaly = {
                flagged,
                confirmed,
                total,
                avg,
                count,
                max,
                ratio,
                ratioThreshold,
                minAmount,
                reason,
                evaluatedAt: new Date().toISOString()
            };

            req.session.pendingPayment = { ...pending, anomaly };
            return callback(anomaly);
        });
    };
    // Attempt to include wallet balance for payment page
    try {
        const Wallet = require('./models/Wallet');
        Wallet.getBalance(Number(req.session.user.id), (wErr, balance) => {
            const walletBalance = (wErr ? 0 : Number(balance || 0));
            User.getLoyaltyPoints(Number(req.session.user.id), (pErr, points) => {
                if (pErr) console.error('User.getLoyaltyPoints error (payment):', pErr);
                computeAnomaly((anomaly) => {
                    return res.render('payment', {
                        total: total,
                        originalTotal: originalTotal,
                        pointsToUse: pointsToUse,
                        loyaltyPoints: Number(points || 0),
                        user: req.session.user,
                        walletBalance: walletBalance.toFixed(2),
                        paymentAnomaly: anomaly
                    });
                });
            });
        });
    } catch (e) {
        User.getLoyaltyPoints(Number(req.session.user.id), (pErr, points) => {
            if (pErr) console.error('User.getLoyaltyPoints error (payment):', pErr);
            computeAnomaly((anomaly) => {
                return res.render('payment', {
                    total: total,
                    originalTotal: originalTotal,
                    pointsToUse: pointsToUse,
                    loyaltyPoints: Number(points || 0),
                    user: req.session.user,
                    walletBalance: '0.00',
                    paymentAnomaly: anomaly
                });
            });
        });
    }
});

// Confirm high-value payment (anomaly warning)
app.post('/payment/confirm-anomaly', checkAuthenticated, (req, res) => {
    if (!req.session.pendingPayment) {
        req.flash('error', 'No pending payment found');
        return res.redirect('/checkout');
    }
    const pending = req.session.pendingPayment || {};
    if (pending.anomaly && pending.anomaly.flagged) {
        const password = (req.body && req.body.password) ? String(req.body.password) : '';
        if (!password) {
            req.flash('error', 'Please enter your password to confirm this payment.');
            return res.redirect('/payment');
        }

        const userId = Number(req.session.user.id);
        connection.query('SELECT id FROM users WHERE id = ? AND password = SHA1(?) LIMIT 1', [userId, password], (err, rows) => {
            if (err) {
                console.error('Password check error (confirm anomaly):', err);
                req.flash('error', 'Unable to verify password. Please try again.');
                return res.redirect('/payment');
            }
            if (!rows || rows.length === 0) {
                req.flash('error', 'Incorrect password. Payment not confirmed.');
                return res.redirect('/payment');
            }

            pending.anomaly.confirmed = true;
            pending.anomaly.confirmedAt = new Date().toISOString();
            req.session.pendingPayment = pending;
            req.flash('success', 'Payment confirmation recorded.');
            return res.redirect('/payment');
        });
        return;
    }
    return res.redirect('/payment');
});

// Wallet routes
app.get('/wallet', checkAuthenticated, walletController.view);
app.post('/wallet/topup', checkAuthenticated, walletController.topup);
app.post('/wallet/pay', checkAuthenticated, walletController.pay);
app.post('/points/pay', checkAuthenticated, paymentController.payWithPoints);

// NETS: generate QR (protected)
app.post('/generateNETSQR', checkAuthenticated, paymentController.generateNetsQr);

// NETS: success callback - finalize order and redirect
app.get('/nets-qr/success', checkAuthenticated, paymentController.netsSuccess);

// NETS: fail callback - redirect to checkout with error
app.get('/nets-qr/fail', checkAuthenticated, (req, res) => {
    req.flash('error', 'Payment failed');
    return res.redirect('/checkout');
});

// SSE endpoint for NETS payment status polling
app.get('/sse/payment-status/:txnRetrievalRef', async (req, res) => {
    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const txnRetrievalRef = req.params.txnRetrievalRef;
    let pollCount = 0;
    const maxPolls = 60; // 5 minutes if polling every 5s
    let frontendTimeoutStatus = 0;

    const interval = setInterval(async () => {
        pollCount++;

        try {
            const response = await axios.post(
                'https://sandbox.nets.openapipaas.com/api/v1/common/payments/nets-qr/query',
                { txn_retrieval_ref: txnRetrievalRef, frontend_timeout_status: frontendTimeoutStatus },
                {
                    headers: {
                        'api-key': process.env.API_KEY,
                        'project-id': process.env.PROJECT_ID,
                        'Content-Type': 'application/json'
                    }
                }
            );

            console.log('Polling response:', response.data);
            res.write(`data: ${JSON.stringify(response.data)}\n\n`);

            const resData = response.data.result && response.data.result.data;

            if (resData && resData.response_code == '00' && resData.txn_status === 1) {
                res.write(`data: ${JSON.stringify({ success: true })}\n\n`);
                clearInterval(interval);
                res.end();
            } else if (frontendTimeoutStatus == 1 && resData && (resData.response_code !== '00' || resData.txn_status === 2)) {
                res.write(`data: ${JSON.stringify({ fail: true, ...resData })}\n\n`);
                clearInterval(interval);
                res.end();
            }

        } catch (err) {
            clearInterval(interval);
            res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
            res.end();
        }

        if (pollCount >= maxPolls) {
            clearInterval(interval);
            frontendTimeoutStatus = 1;
            res.write(`data: ${JSON.stringify({ fail: true, error: 'Timeout' })}\n\n`);
            res.end();
        }
    }, 5000);

    req.on('close', () => {
        clearInterval(interval);
    });
});

// PayPal API: create order
app.post('/api/paypal/create-order', checkAuthenticated, paymentController.createPaypalOrder);

// PayPal API: capture order
app.post('/api/paypal/capture-order', checkAuthenticated, paymentController.capturePaypalOrder);

// Stripe API: create payment intent / finalize
app.post('/api/stripe/create-payment-intent', checkAuthenticated, paymentController.createStripePaymentIntent);
app.post('/api/stripe/finalize-payment', checkAuthenticated, paymentController.finalizeStripePayment);

// Admin user management
app.get('/manageuser', checkAuthenticated, checkAdmin, userController.listUsers);
app.post('/promoteUser/:id', checkAuthenticated, checkAdmin, userController.promoteUser);
app.post('/deleteUser/:id', checkAuthenticated, checkAdmin, userController.deleteUser);
app.post('/addUser', checkAuthenticated, checkAdmin, userController.addUser);

// Admin order management (admin-only routes)
app.get('/manageOrders', checkAuthenticated, checkAdmin, orderController.listOrders);
app.get('/manageOrders/:id', checkAuthenticated, checkAdmin, orderController.viewOrderAdmin);
app.post('/manageOrders/:id/status', checkAuthenticated, checkAdmin, orderController.updateStatus);
app.get('/managePayments', checkAuthenticated, checkAdmin, orderController.listPaymentsAdmin);

// Admin: approve refund for an order (delegated to PaymentController)
app.post('/manageOrders/:id/refund-approve', checkAuthenticated, checkAdmin, paymentController.refundOrder);

// Admin review management (admin only) — use adminList exported by ReviewController
app.get('/manageReviews', checkAuthenticated, checkAdmin, ReviewController.adminList);

// Logout
app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
});

// User review routes (authenticated users)
app.get('/review/:orderId', checkAuthenticated, ReviewController.showForm);
app.post('/review/:orderId', checkAuthenticated, ReviewController.submit);

// Favorites routes
app.get('/favorites', checkAuthenticated, FavoriteController.list);
app.post('/favorite/:productId', checkAuthenticated, FavoriteController.add);
app.post('/favorite/remove/:productId', checkAuthenticated, FavoriteController.remove);

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port http://localhost:${PORT}`));
