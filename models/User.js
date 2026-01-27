const db = require('../db');
let warnedMissingLoyaltyPoints = false;

const User = {
    // Get all users
    getAll: function(callback) {
        const sql = 'SELECT * FROM users';
        db.query(sql, (err, results) => {
            if (err) return callback(err);
            callback(null, results);
        });
    },

    // Get a user by ID
    getById: function(id, callback) {
        const sql = 'SELECT * FROM users WHERE id = ?';
        db.query(sql, [id], (err, results) => {
            if (err) return callback(err);
            callback(null, results.length ? results[0] : null);
        });
    },

    // Add a new user
    // user: { username, email, password, address, contact, role }
    add: function(user, callback) {
        const sql = 'INSERT INTO users (username, email, password, address, contact, role) VALUES (?, ?, SHA(?), ?, ?, ?)';
        const params = [
            user.username,
            user.email,
            user.password,
            user.address || null,
            user.contact || null,
            user.role || 'user'
        ];
        db.query(sql, params, (err, result) => {
            if (err) return callback(err);
            callback(null, result);
        });
    },

    // Update an existing user by ID
    // user: { username, email, password, address, contact, role }
    update: function(id, user, callback) {
        const sql = 'UPDATE users SET username = ?, email = ?, password = ?, address = ?, contact = ?, role = ? WHERE id = ?';
        const params = [
            user.username,
            user.email,
            user.password,
            user.address || null,
            user.contact || null,
            user.role || 'user',
            id
        ];
        db.query(sql, params, (err, result) => {
            if (err) return callback(err);
            callback(null, result);
        });
    },

    // Delete a user by ID
    delete: function(id, callback) {
        const sql = 'DELETE FROM users WHERE id = ?';
        db.query(sql, [id], (err, result) => {
            if (err) return callback(err);
            callback(null, result);
        });
    },

    // Get loyalty points for a user (returns 0 if column missing)
    getLoyaltyPoints: function(id, callback) {
        const sql = 'SELECT loyalty_points FROM users WHERE id = ? LIMIT 1';
        db.query(sql, [id], (err, results) => {
            const isMissingColumn = err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));
            if (isMissingColumn && !warnedMissingLoyaltyPoints) {
                warnedMissingLoyaltyPoints = true;
                console.warn('users.loyalty_points column is missing. Points will stay at 0 until the column is added.');
            }
            if (isMissingColumn) return callback(null, 0);
            if (err) return callback(err);
            const row = results && results[0];
            return callback(null, Number(row && row.loyalty_points ? row.loyalty_points : 0));
        });
    },

    // Add loyalty points (no-op if column missing)
    addLoyaltyPoints: function(id, points, callback) {
        const pts = Math.max(0, parseInt(points, 10) || 0);
        if (!pts) return callback(null);
        const sql = 'UPDATE users SET loyalty_points = loyalty_points + ? WHERE id = ?';
        db.query(sql, [pts, id], (err, result) => {
            const isMissingColumn = err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));
            if (isMissingColumn && !warnedMissingLoyaltyPoints) {
                warnedMissingLoyaltyPoints = true;
                console.warn('users.loyalty_points column is missing. Points will stay at 0 until the column is added.');
            }
            if (isMissingColumn) return callback(null);
            if (err) return callback(err);
            return callback(null, result);
        });
    },

    // Deduct loyalty points (no-op if column missing)
    deductLoyaltyPoints: function(id, points, callback) {
        const pts = Math.max(0, parseInt(points, 10) || 0);
        if (!pts) return callback(null);
        const sql = 'UPDATE users SET loyalty_points = GREATEST(loyalty_points - ?, 0) WHERE id = ?';
        db.query(sql, [pts, id], (err, result) => {
            const isMissingColumn = err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));
            if (isMissingColumn && !warnedMissingLoyaltyPoints) {
                warnedMissingLoyaltyPoints = true;
                console.warn('users.loyalty_points column is missing. Points will stay at 0 until the column is added.');
            }
            if (isMissingColumn) return callback(null);
            if (err) return callback(err);
            return callback(null, result);
        });
    }
};

module.exports = User;
