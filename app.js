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

// Set up multer for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'public/images'); // Directory to save uploaded files
    },
    filename: (req, file, cb) => {
        cb(null, file.originalname);
    }
});
const upload = multer({ storage: storage });

// Set up view engine
app.set('view engine', 'ejs');
// enable static files
app.use(express.static('public'));
// enable form processing
app.use(express.urlencoded({ extended: false }));

// enable JSON parsing (PayPal fetch() sends JSON)
app.use(express.json());

// Session middleware
app.use(session({
    secret: 'secret',
    resave: false,
    saveUninitialized: true,
    // Session expires after 1 week of inactivity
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
        req.flash('success', 'Registration successful! Please log in.');
        res.redirect('/login');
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
            if (req.session.user.role == 'admin')
                res.redirect('/admin');
            else
                res.redirect('/shopping');
        } else {
            req.flash('error', 'Invalid email or password.');
            res.redirect('/login');
        }
    });
});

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

// Payment selection page
app.get('/payment', checkAuthenticated, (req, res) => {
    if (!req.session.pendingPayment) {
        req.flash('error', 'No pending payment found');
        return res.redirect('/checkout');
    }

    const total = req.session.pendingPayment.total;
    res.render('payment', { total: total, user: req.session.user });
});

// NETS: generate QR (protected)
app.post('/generateNETSQR', checkAuthenticated, (req, res) => {
    if (!req.session.pendingPayment) {
        req.flash('error', 'No pending payment found');
        return res.redirect('/checkout');
    }

    // nets.generateQrCode expects req.body.cartTotal
    req.body.cartTotal = req.session.pendingPayment.total;
    return nets.generateQrCode(req, res);
});

// NETS: success callback - finalize order and redirect
app.get('/nets-qr/success', checkAuthenticated, async (req, res) => {
    try {
        const { orderId } = await orderController.finalizePaidOrder(req);
        return res.redirect(`/checkoutconfirm/${orderId}`);
    } catch (err) {
        console.error('Error finalizing order after NETS success:', err);
        req.flash('error', 'Payment failed');
        return res.redirect('/checkout');
    }
});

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
app.post('/api/paypal/create-order', checkAuthenticated, async (req, res) => {
    try {
        const amount = req.session.pendingPayment && req.session.pendingPayment.total;
        if (!amount) return res.status(400).json({ error: 'No pending payment amount' });

        const order = await paypal.createOrder(String(amount));
        const id = order && (order.id || order[0] && order[0].id);
        return res.json({ id });
    } catch (err) {
        console.error('Error creating PayPal order:', err);
        return res.status(500).json({ error: 'PayPal create order failed' });
    }
});

// PayPal API: capture order
app.post('/api/paypal/capture-order', checkAuthenticated, async (req, res) => {
    try {
        const orderID = req.body.orderID || req.body.orderId || req.body.id || req.body.orderID;
        if (!orderID) return res.status(400).json({ error: 'Missing orderID' });

        const capture = await paypal.captureOrder(orderID);

        // Determine success from PayPal capture response
        const success = capture && (capture.status === 'COMPLETED' || (capture.purchase_units && capture.purchase_units[0] && capture.purchase_units[0].payments && capture.purchase_units[0].payments.captures && capture.purchase_units[0].payments.captures[0] && capture.purchase_units[0].payments.captures[0].status === 'COMPLETED'));

        if (success) {
            // finalize order using OrderController helper
            try {
                const { orderId } = await orderController.finalizePaidOrder(req);
                return res.json({ success: true, redirect: `/checkoutconfirm/${orderId}` });
            } catch (finalizeErr) {
                console.error('Error finalizing order after PayPal capture:', finalizeErr);
                return res.status(500).json({ success: false, error: 'Failed to finalize order' });
            }
        } else {
            console.error('PayPal capture failed:', capture);
            return res.json({ success: false });
        }
    } catch (err) {
        console.error('Error capturing PayPal order:', err);
        return res.status(500).json({ error: 'PayPal capture failed' });
    }
});

// Invoice view for a specific order (user must be authenticated)
app.get('/invoice/:orderId', checkAuthenticated, orderController.viewOrder);

// User order history -> authenticated users only (no checkAdmin)
app.get('/order_history', checkAuthenticated, orderController.orderHistory);

// -----------------------
// --- ADMIN ROUTES ---
// -----------------------

app.get('/admin', checkAuthenticated, checkAdmin, (req, res) => {
    res.render('admin', { user: req.session.user });
});

// Admin inventory & product management
app.get('/inventory', checkAuthenticated, checkAdmin, userController.inventory);
app.get('/addProduct', checkAuthenticated, checkAdmin, userController.addProductForm);
app.post('/addProduct', checkAuthenticated, checkAdmin, upload.single('image'), userController.addProduct);
app.get('/updateProduct/:id', checkAuthenticated, checkAdmin, productController.updateForm);
app.post('/updateProduct/:id', checkAuthenticated, checkAdmin, upload.single('image'), productController.update);
app.get('/deleteProduct/:id', checkAuthenticated, checkAdmin, productController.delete);

// Admin user management
app.get('/manageuser', checkAuthenticated, checkAdmin, userController.listUsers);
app.post('/promoteUser/:id', checkAuthenticated, checkAdmin, userController.promoteUser);
app.post('/deleteUser/:id', checkAuthenticated, checkAdmin, userController.deleteUser);
app.post('/addUser', checkAuthenticated, checkAdmin, userController.addUser);

// Admin order management (admin-only routes)
app.get('/manageOrders', checkAuthenticated, checkAdmin, orderController.listOrders);
app.get('/manageOrders/:id', checkAuthenticated, checkAdmin, orderController.viewOrderAdmin);
app.post('/manageOrders/:id/status', checkAuthenticated, checkAdmin, orderController.updateStatus);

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
