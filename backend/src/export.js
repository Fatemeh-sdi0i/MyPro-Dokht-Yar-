// خروجی کامل یک مزون (شکل پشتیبان سرور). q می‌تواند pool یا client تراکنش باشد؛ هر دو query دارند.
// ردیف‌های حذف‌نرم‌شده هم هستند تا بازگردانی تاریخچه‌ی مالی و مشتری را کامل نگه دارد؛ نمایش‌ها آن‌ها را فیلتر می‌کنند.
async function buildExport(q, shopId) {
  const [shop, customers, orders, staff, transactions, statusLog, payments, assignments, wagePayments] = await Promise.all([
    q.query('SELECT * FROM shops WHERE id=$1', [shopId]),
    q.query('SELECT id,name,phone,note,tier,deleted_at,measure_bust,measure_waist,measure_hip,measure_length,measure_sleeve,measure_arm,measure_wrist,measure_shoulder,measure_torso,custom_measures FROM customers WHERE shop_id=$1 ORDER BY name, id', [shopId]),
    q.query(`SELECT o.id, o.order_no, o.customer_id, c.name AS customer, o.type, o.description, o.status, o.price,
                    o.created_on, o.due_on, o.deleted_at,
                    o.measure_bust, o.measure_waist, o.measure_hip, o.measure_length,
                    o.measure_sleeve, o.measure_arm, o.measure_wrist, o.measure_shoulder, o.measure_torso,
                    o.custom_measures
               FROM orders o JOIN customers c ON c.id = o.customer_id
              WHERE o.shop_id = $1 ORDER BY o.order_no, o.id`, [shopId]),
    q.query('SELECT id,name,role_title,phone,active,deleted_at FROM staff WHERE shop_id=$1 ORDER BY name, id', [shopId]),
    q.query('SELECT id,kind,category,amount,occurred_on,note,deleted_at FROM transactions WHERE shop_id=$1 ORDER BY occurred_on, id', [shopId]),
    q.query(`SELECT l.order_id, l.from_status, l.to_status, l.changed_at
               FROM order_status_log l JOIN orders o ON o.id = l.order_id
              WHERE o.shop_id = $1 ORDER BY l.changed_at, l.id`, [shopId]),
    q.query(`SELECT p.id, p.order_id, p.amount, p.paid_on, p.note, p.created_at, p.voided_at, p.void_reason
               FROM order_payments p WHERE p.shop_id = $1 ORDER BY p.created_at, p.id`, [shopId]),
    q.query(`SELECT a.id, a.order_id, a.staff_id, a.agreed_wage, a.created_at, a.removed_at
               FROM order_assignments a WHERE a.shop_id = $1 ORDER BY a.created_at, a.id`, [shopId]),
    q.query(`SELECT w.id, w.staff_id, w.amount, w.paid_on, w.note, w.created_at
               FROM staff_wage_payments w WHERE w.shop_id = $1 ORDER BY w.created_at, w.id`, [shopId]),
  ]);
  const s = shop.rows[0];
  if (!s) throw new Error('مزون پیدا نشد');
  return {
    exported_at: new Date().toISOString(),
    shop: { shop_name: s.name, owner_name: s.owner_name, phone: s.phone, address: s.address, currency: s.currency },
    customers: customers.rows,
    orders: orders.rows,
    staff: staff.rows,
    transactions: transactions.rows,
    status_log: statusLog.rows,
    payments: payments.rows,
    assignments: assignments.rows,
    wage_payments: wagePayments.rows,
  };
}

module.exports = { buildExport };
