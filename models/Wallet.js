const db = require('../db');

const Wallet = {
    // Get current balance (prefers wallets.balance; falls back to users.wallet_balance; else sums wallet_transactions)
    getBalance(userId, callback) {
        const walletSql = 'SELECT balance FROM wallets WHERE users_id = ? LIMIT 1';
        db.query(walletSql, [userId], (wErr, wRows) => {
            const missingWalletsTable = wErr && (wErr.code === 'ER_NO_SUCH_TABLE' || (wErr.message && wErr.message.toLowerCase().includes('doesn\\\'t exist')));
            if (!wErr && wRows && wRows[0] && typeof wRows[0].balance !== 'undefined') {
                return callback(null, Number(wRows[0].balance || 0));
            }

            if (wErr && !missingWalletsTable) return callback(wErr);

            const sql = 'SELECT wallet_balance FROM users WHERE id = ? LIMIT 1';
            db.query(sql, [userId], (err, rows) => {
                const isMissingColumn = err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));
                if (isMissingColumn) {
                    const sumSql = 'SELECT COALESCE(SUM(amount),0) as bal FROM wallet_transactions WHERE users_id = ?';
                    return db.query(sumSql, [userId], (sErr, sRows) => {
                        if (sErr) return callback(sErr);
                        return callback(null, Number((sRows && sRows[0] && sRows[0].bal) || 0));
                    });
                }

                if (err) return callback(err);
                if (rows && rows[0] && typeof rows[0].wallet_balance !== 'undefined') {
                    return callback(null, Number(rows[0].wallet_balance || 0));
                }

                const sumSql = 'SELECT COALESCE(SUM(amount),0) as bal FROM wallet_transactions WHERE users_id = ?';
                db.query(sumSql, [userId], (sErr, sRows) => {
                    if (sErr) return callback(sErr);
                    return callback(null, Number((sRows && sRows[0] && sRows[0].bal) || 0));
                });
            });
        });
    },

    // Credit wallet (top-up or refund)
    credit(userId, amount, meta, callback) {
        const m = meta || {};
        db.beginTransaction(txErr => {
            if (txErr) return callback(txErr);

            const walletSql = 'SELECT id, balance FROM wallets WHERE users_id = ? LIMIT 1 FOR UPDATE';
            db.query(walletSql, [userId], (wErr, wRows) => {
                const missingWalletsTable = wErr && (wErr.code === 'ER_NO_SUCH_TABLE' || (wErr.message && wErr.message.toLowerCase().includes('doesn\\\'t exist')));
                if (wErr && !missingWalletsTable) return db.rollback(() => callback(wErr));

                const ensureWallet = (cb) => {
                    if (wRows && wRows[0]) return cb(null, wRows[0]);
                    const createSql = 'INSERT INTO wallets (users_id, balance, status, created_at, updated_at) VALUES (?, 0, \'active\', NOW(), NOW())';
                    db.query(createSql, [userId], (cErr, cRes) => {
                        if (cErr) return cb(cErr);
                        return cb(null, { id: cRes.insertId, balance: 0 });
                    });
                };

                ensureWallet((eErr, walletRow) => {
                    if (eErr) return db.rollback(() => callback(eErr));

                    const beforeBal = Number(walletRow.balance || 0);
                    const afterBal = beforeBal + Number(amount || 0);
                    const updateSql = 'UPDATE wallets SET balance = ?, updated_at = NOW() WHERE id = ?';
                    db.query(updateSql, [afterBal, walletRow.id], (upErr) => {
                        if (upErr) return db.rollback(() => callback(upErr));

                        let type = String((m.type || 'topup')).toUpperCase();
                        if (type === 'PURCHASE') type = 'PAY_ORDER';
                        if (type === 'TOPUP') type = 'TOPUP';
                        if (type === 'REFUND') type = 'REFUND';
                        if (type === 'ADJUSTMENT') type = 'ADJUSTMENT';
                        if (type === 'REVERSAL') type = 'REVERSAL';
                        if (!['TOPUP', 'PAY_ORDER', 'REFUND', 'ADJUSTMENT', 'REVERSAL'].includes(type)) {
                            type = 'TOPUP';
                        }
                        const direction = 'CREDIT';
                        const extTxnId = (m.external_txn_id && Number.isFinite(Number(m.external_txn_id))) ? Number(m.external_txn_id) : null;
                        const reference = m.provider_ref ? String(m.provider_ref).slice(0, 64) : (m.provider ? String(m.provider).slice(0, 64) : null);
                        const description = m.provider ? String(m.provider).slice(0, 255) : null;

                        const insertSql = `INSERT INTO wallet_transactions
                          (wallet_id, users_id, type, direction, amount, currency, order_id, external_txn_id, status, reference, description, balance_before, balance_after, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                        const params = [
                            walletRow.id,
                            userId,
                            type,
                            direction,
                            Number(amount || 0),
                            'SGD',
                            m.order_id || null,
                            extTxnId,
                            'COMPLETED',
                            reference,
                            description,
                            beforeBal,
                            afterBal
                        ];

                        db.query(insertSql, params, (insErr) => {
                            if (insErr) return db.rollback(() => callback(insErr));
                            return db.commit((cErr) => {
                                if (cErr) return db.rollback(() => callback(cErr));
                                return callback(null);
                            });
                        });
                    });
                });
            });
        });
    },

    // Debit wallet for purchase
    debit(userId, amount, meta, callback) {
        const m = meta || {};
        db.beginTransaction(txErr => {
            if (txErr) return callback(txErr);

            const walletSql = 'SELECT id, balance FROM wallets WHERE users_id = ? LIMIT 1 FOR UPDATE';
            db.query(walletSql, [userId], (wErr, wRows) => {
                const missingWalletsTable = wErr && (wErr.code === 'ER_NO_SUCH_TABLE' || (wErr.message && wErr.message.toLowerCase().includes('doesn\\\'t exist')));
                if (wErr && !missingWalletsTable) return db.rollback(() => callback(wErr));

                const ensureWallet = (cb) => {
                    if (wRows && wRows[0]) return cb(null, wRows[0]);
                    const createSql = 'INSERT INTO wallets (users_id, balance, status, created_at, updated_at) VALUES (?, 0, \'active\', NOW(), NOW())';
                    db.query(createSql, [userId], (cErr, cRes) => {
                        if (cErr) return cb(cErr);
                        return cb(null, { id: cRes.insertId, balance: 0 });
                    });
                };

                ensureWallet((eErr, walletRow) => {
                    if (eErr) return db.rollback(() => callback(eErr));

                    const beforeBal = Number(walletRow.balance || 0);
                    const amt = Number(amount || 0);
                    if (beforeBal < amt) return db.rollback(() => callback(new Error('Insufficient wallet balance')));

                    const afterBal = beforeBal - amt;
                    const updateSql = 'UPDATE wallets SET balance = ?, updated_at = NOW() WHERE id = ?';
                    db.query(updateSql, [afterBal, walletRow.id], (upErr) => {
                        if (upErr) return db.rollback(() => callback(upErr));

                        let type = String((m.type || 'pay_order')).toUpperCase();
                        if (type === 'PURCHASE') type = 'PAY_ORDER';
                        if (type === 'TOPUP') type = 'TOPUP';
                        if (type === 'REFUND') type = 'REFUND';
                        if (type === 'ADJUSTMENT') type = 'ADJUSTMENT';
                        if (type === 'REVERSAL') type = 'REVERSAL';
                        if (!['TOPUP', 'PAY_ORDER', 'REFUND', 'ADJUSTMENT', 'REVERSAL'].includes(type)) {
                            type = 'PAY_ORDER';
                        }
                        const direction = 'DEBIT';
                        const extTxnId = (m.external_txn_id && Number.isFinite(Number(m.external_txn_id))) ? Number(m.external_txn_id) : null;
                        const reference = m.provider_ref ? String(m.provider_ref).slice(0, 64) : (m.provider ? String(m.provider).slice(0, 64) : null);
                        const description = m.provider ? String(m.provider).slice(0, 255) : null;

                        const insertSql = `INSERT INTO wallet_transactions
                          (wallet_id, users_id, type, direction, amount, currency, order_id, external_txn_id, status, reference, description, balance_before, balance_after, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
                        const params = [
                            walletRow.id,
                            userId,
                            type,
                            direction,
                            amt,
                            'SGD',
                            m.order_id || null,
                            extTxnId,
                            'COMPLETED',
                            reference,
                            description,
                            beforeBal,
                            afterBal
                        ];

                        db.query(insertSql, params, (insErr) => {
                            if (insErr) return db.rollback(() => callback(insErr));
                            return db.commit((cErr) => {
                                if (cErr) return db.rollback(() => callback(cErr));
                                return callback(null);
                            });
                        });
                    });
                });
            });
        });
    },

    listTransactions(userId, callback) {
        const sql = 'SELECT * FROM wallet_transactions WHERE users_id = ? ORDER BY created_at DESC';
        db.query(sql, [userId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, rows || []);
        });
    }
};

module.exports = Wallet;
