const db = require('../db');

const Transaction = {
    // tx: { order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status }
    create(tx, callback) {
        const sqlWithReason = `INSERT INTO transactions (order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
        const paramsWithReason = [tx.order_id || null, tx.users_id || null, tx.payment_provider || null, tx.provider_order_id || null, tx.provider_payer_id || null, tx.amount || 0, tx.currency || 'SGD', tx.status || 'Pending', tx.reason || null];

        // Try inserting including reason column. If DB doesn't have the column yet, fall back to legacy insert.
        db.query(sqlWithReason, paramsWithReason, (err, result) => {
            if (!err) return callback(null, result.insertId);

            // If column 'reason' doesn't exist, or provider id columns are NOT NULL and were passed as NULL,
            // try a legacy insert without the `reason` column but using empty-string fallbacks for provider ids
            const isMissingColumn = err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));
            const isNullConstraint = err && (err.code === 'ER_BAD_NULL_ERROR' || (err.message && err.message.toLowerCase().includes('cannot be null')));

            if (isMissingColumn || isNullConstraint) {
                const legacySql = `INSERT INTO transactions (order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                // Use empty-string fallback for provider ids to avoid NOT NULL constraint failures on older schemas
                const legacyParams = [
                    tx.order_id || null,
                    tx.users_id || null,
                    tx.payment_provider || null,
                    (tx.provider_order_id == null) ? '' : tx.provider_order_id,
                    (tx.provider_payer_id == null) ? '' : tx.provider_payer_id,
                    tx.amount || 0,
                    tx.currency || 'SGD',
                    tx.status || 'Pending'
                ];

                db.query(legacySql, legacyParams, (legacyErr, legacyRes) => {
                    if (legacyErr) return callback(legacyErr);
                    return callback(null, legacyRes.insertId);
                });
                return;
            }

            // Other errors: return original error
            return callback(err);
        });
    },

    // find latest transaction for an order and provider
    findLatestByOrder(orderId, provider, callback) {
        const sql = `SELECT * FROM transactions WHERE order_id = ? AND payment_provider = ? ORDER BY id DESC LIMIT 1`;
        db.query(sql, [orderId, provider], (err, rows) => {
            if (err) return callback(err);
            return callback(null, Array.isArray(rows) && rows[0] ? rows[0] : null);
        });
    },

    // Find latest refund-related transaction (paypal, nets, manual, refund_request)
    findLatestRefundForOrder(orderId, callback) {
        const sql = `SELECT * FROM transactions WHERE order_id = ? AND payment_provider IN ('paypal','nets','manual','refund_request') ORDER BY id DESC LIMIT 1`;
        db.query(sql, [orderId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, Array.isArray(rows) && rows[0] ? rows[0] : null);
        });
    }
};

module.exports = Transaction;
