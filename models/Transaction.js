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
                // If there's no associated order_id, omit the order_id column entirely to avoid NOT NULL / FK issues
                if (tx.order_id == null) {
                    const legacySqlNoOrder = `INSERT INTO transactions (users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`;
                    const legacyParamsNoOrder = [
                        tx.users_id || null,
                        tx.payment_provider || null,
                        (tx.provider_order_id == null) ? '' : tx.provider_order_id,
                        (tx.provider_payer_id == null) ? '' : tx.provider_payer_id,
                        tx.amount || 0,
                        tx.currency || 'SGD',
                        tx.status || 'Pending'
                    ];

                    return db.query(legacySqlNoOrder, legacyParamsNoOrder, (legacyErr, legacyRes) => {
                        if (legacyErr) return callback(legacyErr);
                        return callback(null, legacyRes.insertId);
                    });
                }

                const legacySql = `INSERT INTO transactions (order_id, users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                const legacyParams = [
                    tx.order_id,
                    tx.users_id || null,
                    tx.payment_provider || null,
                    (tx.provider_order_id == null) ? '' : tx.provider_order_id,
                    (tx.provider_payer_id == null) ? '' : tx.provider_payer_id,
                    tx.amount || 0,
                    tx.currency || 'SGD',
                    tx.status || 'Pending'
                ];

                db.query(legacySql, legacyParams, (legacyErr, legacyRes) => {
                    if (!legacyErr) return callback(null, legacyRes.insertId);

                    // If legacy insert failed due to foreign key constraint (order_id referencing non-existent order),
                    // try again with explicit NULL for order_id to avoid FK checks.
                    const isFkError = legacyErr && legacyErr.code === 'ER_NO_REFERENCED_ROW_2';
                    if (isFkError) {
                        const retrySql = `INSERT INTO transactions (users_id, payment_provider, provider_order_id, provider_payer_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`;
                        const retryParams = [
                            tx.users_id || null,
                            tx.payment_provider || null,
                            (tx.provider_order_id == null) ? '' : tx.provider_order_id,
                            (tx.provider_payer_id == null) ? '' : tx.provider_payer_id,
                            tx.amount || 0,
                            tx.currency || 'SGD',
                            tx.status || 'Pending'
                        ];

                        return db.query(retrySql, retryParams, (retryErr, retryRes) => {
                            if (retryErr) return callback(retryErr);
                            return callback(null, retryRes.insertId);
                        });
                    }

                    return callback(legacyErr);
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

    // Find latest refund-related transaction (paypal, nets, stripe, manual, refund_request)
    findLatestRefundForOrder(orderId, callback) {
        const sql = `SELECT * FROM transactions WHERE order_id = ? AND payment_provider IN ('paypal','nets','stripe','manual','refund_request') ORDER BY id DESC LIMIT 1`;
        db.query(sql, [orderId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, Array.isArray(rows) && rows[0] ? rows[0] : null);
        });
    },

    // Find latest payment transaction for an order (excludes refund/manual/request)
    findLatestPaymentForOrder(orderId, callback) {
        const sql = `SELECT * FROM transactions WHERE order_id = ? AND payment_provider IN ('paypal','nets','stripe','wallet','points') ORDER BY id DESC LIMIT 1`;
        db.query(sql, [orderId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, Array.isArray(rows) && rows[0] ? rows[0] : null);
        });
    },

    // Find latest refund outcome transaction (excluding refund_request/manual request)
    findLatestRefundOutcomeForOrder(orderId, callback) {
        const sql = `SELECT * FROM transactions WHERE order_id = ? AND payment_provider IN ('paypal','nets','stripe','wallet','manual') ORDER BY id DESC LIMIT 1`;
        db.query(sql, [orderId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, Array.isArray(rows) && rows[0] ? rows[0] : null);
        });
    },

    // Aggregate payment providers by user for admin reporting
    getPaymentSummaryForUsers(userIds, callback) {
        const ids = Array.isArray(userIds) ? userIds.filter(Boolean) : [];
        if (!ids.length) return callback(null, []);

        const placeholders = ids.map(() => '?').join(',');
        const sql = `
            SELECT users_id,
                   GROUP_CONCAT(DISTINCT payment_provider ORDER BY payment_provider SEPARATOR ', ') AS providers,
                   COUNT(*) AS payment_count,
                   MAX(created_at) AS last_payment_at
            FROM transactions
            WHERE users_id IN (${placeholders})
              AND payment_provider IN ('paypal','nets','stripe','wallet','points')
            GROUP BY users_id
        `;

        db.query(sql, ids, (err, rows) => {
            if (err) return callback(err);
            return callback(null, rows || []);
        });
    },

    // Get recent payment stats for a user (for anomaly detection)
    // Returns { count, avg, min, max, sampleSize }
    getRecentPaymentStats(userId, limit, callback) {
        const uid = Number(userId);
        const lim = Math.max(1, Math.min(20, Number(limit || 5)));
        if (!uid) return callback(null, { count: 0, avg: 0, min: 0, max: 0, sampleSize: lim });

        const sql = `
            SELECT AVG(amount) AS avg_amount,
                   MIN(amount) AS min_amount,
                   MAX(amount) AS max_amount,
                   COUNT(*) AS cnt
            FROM (
                SELECT amount
                FROM transactions
                WHERE users_id = ?
                  AND payment_provider IN ('paypal','nets','stripe','wallet','points')
                  AND status IN ('Completed','Succeeded','Success')
                ORDER BY id DESC
                LIMIT ?
            ) t
        `;

        db.query(sql, [uid, lim], (err, rows) => {
            if (err) return callback(err);
            const row = Array.isArray(rows) && rows[0] ? rows[0] : {};
            return callback(null, {
                count: Number(row.cnt || 0),
                avg: Number(row.avg_amount || 0),
                min: Number(row.min_amount || 0),
                max: Number(row.max_amount || 0),
                sampleSize: lim
            });
        });
    }
};

module.exports = Transaction;
