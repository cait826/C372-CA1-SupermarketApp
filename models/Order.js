const db = require('../db');

const Order = {

    // Create a new order + items (transactional).
    // orderItems = [{ productId, quantity, priceEach }, ...]
    // callback(err, orderId, total)
    createOrder(userId, orderItems, callback) {
        if (!Array.isArray(orderItems) || orderItems.length === 0) {
            return callback(new Error('Order must contain at least one item'));
        }

        const total = orderItems.reduce((sum, it) => {
            const price = Number(it.priceEach ?? it.price ?? 0);
            const qty = Number(it.quantity ?? 0);
            return sum + price * qty;
        }, 0);

        const insertOrderSql = `
            INSERT INTO orders (users_id, total_price, order_date, status)
            VALUES (?, ?, NOW(), 'Completed')
        `;

        const insertItemsSql = `
            INSERT INTO orders_items (orders_id, products_id, quantity, price_each)
            VALUES ?
        `;

        db.beginTransaction((txErr) => {
            if (txErr) return callback(txErr);

            db.query(insertOrderSql, [userId, total], (insErr, insRes) => {
                if (insErr) {
                    return db.rollback(() => callback(insErr));
                }

                const orderId = insRes.insertId;

                const values = orderItems.map(it => [
                    orderId,
                    it.productId,
                    it.quantity,
                    it.priceEach
                ]);

                db.query(insertItemsSql, [values], (itemsErr) => {
                    if (itemsErr) {
                        return db.rollback(() => callback(itemsErr));
                    }

                    // Deduct stock for each ordered item (prevent negative stock using GREATEST)
                    const updateProdSql = 'UPDATE products SET quantity = GREATEST(quantity - ?, 0) WHERE id = ?';

                    let idx = 0;
                    const doNextUpdate = () => {
                        if (idx >= orderItems.length) {
                            // all updates done -> commit
                            return db.commit((commitErr) => {
                                if (commitErr) {
                                    return db.rollback(() => callback(commitErr));
                                }
                                return callback(null, orderId, total);
                            });
                        }

                        const it = orderItems[idx++];
                        const qty = Number(it.quantity || 0);
                        const pid = Number(it.productId || 0);

                        // skip invalid entries
                        if (!pid || qty <= 0) return doNextUpdate();

                        db.query(updateProdSql, [qty, pid], (prodErr) => {
                            if (prodErr) {
                                return db.rollback(() => callback(prodErr));
                            }
                            // proceed to next
                            doNextUpdate();
                        });
                    };

                    doNextUpdate();
                });
            });
        });
    },

    // Get all orders for admin
    getAll(callback) {
        const sql = `
            SELECT o.*, u.username
            FROM orders o
            LEFT JOIN users u ON o.users_id = u.id
            ORDER BY o.id DESC
        `;
        db.query(sql, (err, rows) => {
            if (err) return callback(err);
            return callback(null, rows);
        });
    },

    // Get one order with its items
    // callback(err, { order: {...}, items: [...] })
    getById(orderId, callback) {
        const orderSql = `
            SELECT o.*, u.username
            FROM orders o
            JOIN users u ON o.users_id = u.id
            WHERE o.id = ?
            LIMIT 1
        `;

        const itemsSql = `
            SELECT
                oi.quantity,
                oi.price_each,
                p.productName,
                p.image
            FROM orders_items oi
            JOIN products p ON oi.products_id = p.id
            WHERE oi.orders_id = ?
        `;

        db.query(orderSql, [orderId], (err, orderRows) => {
            if (err) return callback(err);
            if (!orderRows || orderRows.length === 0) return callback(null, null);

            const o = orderRows[0];

            db.query(itemsSql, [orderId], (err2, itemRows) => {
                if (err2) return callback(err2);

                const items = (itemRows || []).map(r => {
                    const qty = Number(r.quantity || 0);
                    const priceEach = Number(r.price_each || 0);
                    return {
                        productName: r.productName,
                        image: r.image,
                        quantity: qty,
                        priceEach: priceEach,
                        subtotal: Number((priceEach * qty).toFixed(2))
                    };
                });

                const orderObj = {
                    id: o.id,
                    userId: o.users_id,
                    username: o.username,
                    total_price: Number(o.total_price || 0),
                    order_date: o.order_date,
                    status: o.status
                };

                // include refund information if present
                if (typeof o.refund_requested !== 'undefined') orderObj.refundRequested = Boolean(o.refund_requested);
                if (typeof o.refund_approved !== 'undefined') orderObj.refundApproved = Boolean(o.refund_approved);
                if (typeof o.refund_amount !== 'undefined') orderObj.refundAmount = Number(o.refund_amount || 0);

                return callback(null, { order: orderObj, items });
            });
        });
    },

    // Update order status
    updateStatus(orderId, status, callback) {
        const cb = (typeof callback === 'function') ? callback : function() {};
        const selectSql = 'SELECT status FROM orders WHERE id = ? LIMIT 1';
        db.query(selectSql, [orderId], (selErr, selRows) => {
            if (selErr) return cb(selErr);
            if (!selRows || selRows.length === 0) return cb(new Error('Order not found'));

            const prevStatus = selRows[0].status;

            const sql = 'UPDATE orders SET status = ? WHERE id = ?';
            db.query(sql, [status, orderId], (err, result) => {
                if (err) return cb(err);

                // Only apply stock adjustments when changing TO "Completed" and previous status was NOT "Completed"
                if (status === 'Completed' && prevStatus !== 'Completed') {
                    const itemsSql = 'SELECT products_id, quantity FROM orders_items WHERE orders_id = ?';
                    db.query(itemsSql, [orderId], (itemsErr, itemsRows) => {
                        if (itemsErr) {
                            console.error('Failed to fetch order items for stock update:', itemsErr);
                            return cb(null, result);
                        }

                        if (!itemsRows || itemsRows.length === 0) {
                            return cb(null, result);
                        }

                        let pending = itemsRows.length;
                        itemsRows.forEach(item => {
                            const qty = Number(item.quantity || 0);
                            const pid = Number(item.products_id);
                            if (!pid || qty <= 0) {
                                pending--;
                                if (pending === 0) return cb(null, result);
                                return;
                            }

                            const updateProdSql = 'UPDATE products SET quantity = GREATEST(quantity - ?, 0) WHERE id = ?';
                            db.query(updateProdSql, [qty, pid], (prodErr) => {
                                if (prodErr) {
                                    console.error('Failed to decrement product stock for productId', pid, prodErr);
                                }
                                pending--;
                                if (pending === 0) return cb(null, result);
                            });
                        });
                    });
                } else {
                    return cb(null, result);
                }
            });
        });
    },

    // Get all orders for a specific user (by users_id)
    // callback(err, rows) where rows contain: id, users_id, total_price, order_date, status
    getByUserId(userId, callback) {
        const sql = `
            SELECT o.*
            FROM orders o
            WHERE users_id = ?
            ORDER BY order_date DESC
        `;
        db.query(sql, [userId], (err, rows) => {
            if (err) return callback(err);
            return callback(null, rows);
        });
    }
,

    // User requests a refund for an order (marks refund_requested and records amount)
    requestRefund(orderId, amount, callback) {
        // First, set the refund_requested flag. Some schemas may not have refund_amount column,
        // so update it in a separate query and ignore missing-column errors.
        const sqlFlag = 'UPDATE orders SET refund_requested = 1 WHERE id = ? AND refund_requested = 0';
        db.query(sqlFlag, [orderId], (err, result) => {
            if (err) return callback(err);

            // Try to write refund_amount if the column exists. Ignore ER_BAD_FIELD_ERROR.
            const sqlAmt = 'UPDATE orders SET refund_amount = ? WHERE id = ?';
            db.query(sqlAmt, [amount || 0, orderId], (amtErr) => {
                if (amtErr) {
                    const isMissing = (amtErr && (amtErr.code === 'ER_BAD_FIELD_ERROR' || (amtErr.message && amtErr.message.toLowerCase().includes('unknown column'))));
                    if (isMissing) {
                        // Column doesn't exist — treat as non-fatal
                        return callback(null, result);
                    }
                    return callback(amtErr);
                }
                return callback(null, result);
            });
        });
    },

    // Admin approves refund (marks refund_approved and sets status to Refunded)
    approveRefund(orderId, callback) {
        // Use a transaction: mark order refunded and restore product stock quantities
        db.beginTransaction(txErr => {
            if (txErr) return callback(txErr);

            // Attempt primary update that sets refund flags and status.
            const primarySql = 'UPDATE orders SET refund_approved = 1, refund_requested = 1, status = ? WHERE id = ? AND refund_approved = 0';
            const doRestore = (result) => {
                // If no rows affected, nothing to do
                try {
                    const affected = (result && result.affectedRows) ? result.affectedRows : 0;
                    if (!affected) {
                        return db.commit(commitErr => {
                            if (commitErr) return db.rollback(() => callback(commitErr));
                            return callback(null, result);
                        });
                    }
                } catch (e) {
                    // safety
                }

                // Fetch order items to restore stock
                const itemsSql = 'SELECT products_id, quantity FROM orders_items WHERE orders_id = ?';
                db.query(itemsSql, [orderId], (itemsErr, itemsRows) => {
                    if (itemsErr) return db.rollback(() => callback(itemsErr));

                    if (!itemsRows || itemsRows.length === 0) {
                        return db.commit(commitErr2 => {
                            if (commitErr2) return db.rollback(() => callback(commitErr2));
                            return callback(null, result);
                        });
                    }

                    let pending = itemsRows.length;
                    itemsRows.forEach(item => {
                        const qty = Number(item.quantity || 0);
                        const pid = Number(item.products_id || item.product_id || 0);
                        if (!pid || qty <= 0) {
                            pending--;
                            if (pending === 0) {
                                return db.commit(commitErr3 => {
                                    if (commitErr3) return db.rollback(() => callback(commitErr3));
                                    return callback(null, result);
                                });
                            }
                            return;
                        }

                        const updateSql = 'UPDATE products SET quantity = quantity + ? WHERE id = ?';
                        db.query(updateSql, [qty, pid], (updErr) => {
                            if (updErr) {
                                console.error('Failed to restore product stock for productId', pid, updErr);
                                // continue restoring other items but mark error
                            }
                            pending--;
                            if (pending === 0) {
                                return db.commit(commitErr4 => {
                                    if (commitErr4) return db.rollback(() => callback(commitErr4));
                                    return callback(null, result);
                                });
                            }
                        });
                    });
                });
            };

            const isMissingColumn = (err) => err && (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.toLowerCase().includes('unknown column')));

            db.query(primarySql, ['Refunded', orderId], (err, result) => {
                if (err) {
                    // If schema doesn't have refund_approved or refund_requested, try fallbacks.
                    if (isMissingColumn(err)) {
                        // First fallback: set refund_requested and status (if refund_requested exists)
                        const fallbackSql1 = 'UPDATE orders SET refund_requested = 1, status = ? WHERE id = ?';
                        db.query(fallbackSql1, ['Refunded', orderId], (ferr1, fres1) => {
                            if (ferr1) {
                                if (isMissingColumn(ferr1)) {
                                    // Final fallback: only update status
                                    const fallbackSql2 = 'UPDATE orders SET status = ? WHERE id = ?';
                                    db.query(fallbackSql2, ['Refunded', orderId], (ferr2, fres2) => {
                                        if (ferr2) return db.rollback(() => callback(ferr2));
                                        return doRestore(fres2);
                                    });
                                } else {
                                    return db.rollback(() => callback(ferr1));
                                }
                            } else {
                                return doRestore(fres1);
                            }
                        });
                    } else {
                        return db.rollback(() => callback(err));
                    }
                } else {
                    return doRestore(result);
                }
            });
        });
    }
};

module.exports = Order;


