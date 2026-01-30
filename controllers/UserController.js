// ...existing code...
const Product = require('../models/Product');
const User = require('../models/User');
const Transaction = require('../models/Transaction');

function isAdmin(req) {
    return req.session.user && req.session.user.role === 'admin';
}

const UserController = {

    // View product inventory (admin only)
    inventory: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        Product.getAll((err, products) => {
            if (err) return res.status(500).send('Database error');
            res.render('inventory', { products, user: req.session.user });
        });
    },       

    // Render add product form (admin only)
    addProductForm: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');
        res.render('addProduct', { user: req.session.user });
    },

    // Add a new product (admin only) - expects form data and optional file (req.file)
    addProduct: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        const newProduct = {
            productName: req.body.name,
            quantity: req.body.quantity,
            price: req.body.price,
            image: req.file ? req.file.filename : (req.body.image || null),
            category: req.body.category
        };

        Product.add(newProduct, (err) => {
            if (err) return res.status(500).send('Database error');
            res.redirect('/inventory');
        });
    },

    // View and manage all users (admin only)
    listUsers: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        User.getAll((err, users) => {
            if (err) return res.status(500).send('Database error');
            const list = Array.isArray(users) ? users : [];
            const userIds = list.map(u => u.id);

            Transaction.getPaymentSummaryForUsers(userIds, (txErr, rows) => {
                if (txErr) console.error('getPaymentSummaryForUsers error:', txErr);

                const map = {};
                (rows || []).forEach(r => {
                    map[r.users_id] = {
                        providers: r.providers || '',
                        count: Number(r.payment_count || 0),
                        lastPaymentAt: r.last_payment_at || null
                    };
                });

                list.forEach(u => {
                    const s = map[u.id] || { providers: '', count: 0, lastPaymentAt: null };
                    u.paymentProviders = s.providers;
                    u.paymentCount = s.count;
                    u.lastPaymentAt = s.lastPaymentAt;
                });

                res.render('manageuser', { users: list, user: req.session.user });
            });
        });
    },

    // Promote a user to admin (admin only)
    promoteUser: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        const id = req.params.id;
        User.getById(id, (err, existingUser) => {
            if (err) return res.status(500).send('Database error');
            if (!existingUser) return res.status(404).send('User not found');

            const updatedUser = {
                username: req.body.username || existingUser.username,
                email: req.body.email || existingUser.email,
                password: existingUser.password,
                address: req.body.address || existingUser.address,
                contact: req.body.contact || existingUser.contact,
                role: req.body.role || existingUser.role
            };

            User.update(id, updatedUser, (err) => {
                if (err) return res.status(500).send('Database error');
                res.redirect('/manageuser');
            });
        });
    },

    // Delete a user (admin only)
    deleteUser: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        const id = req.params.id;
        User.delete(id, (err) => {
            if (err) return res.status(500).send('Database error');
            res.redirect('/manageuser');
        });
    },

    //add a new user (admin only)
    addUser: function (req, res) {
        if (!isAdmin(req)) return res.status(403).send('Forbidden');

        const { username, email, password, address, contact, role } = req.body;

        // Validate all fields
        if (!username || !email || !password || !address || !contact || !role) {
            return res.status(400).send('All fields are required.');
        }

        const newUser = {
            username,
            email,
            password, // Will be hashed by User.add method
            address,
            contact,
            role
        };

        User.add(newUser, (err, result) => {
            if (err) {
                console.error('Error adding user:', err);
                return res.status(500).send('Database error: ' + err.message);
            }
            res.redirect('/manageuser');
        });
    }
};

module.exports = UserController;
// ...existing code...
