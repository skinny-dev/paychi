export const ORDER_STATUSES = [
  'submitted',        // waiting for an operator (or the system) to quote
  'quoted',           // price known; user picks a payment method
  'awaiting_payment', // method chosen, amount locked until the deadline
  'payment_submitted',// user sent a receipt / tx hash
  'paid',             // operator verified the payment; fulfilment in progress
  'completed',
  'rejected',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  submitted: ['quoted', 'rejected', 'cancelled'],
  quoted: ['quoted', 'awaiting_payment', 'rejected', 'cancelled'],
  awaiting_payment: ['awaiting_payment', 'payment_submitted', 'paid', 'quoted', 'rejected', 'cancelled'],
  payment_submitted: ['payment_submitted', 'paid', 'awaiting_payment', 'rejected'],
  paid: ['completed', 'rejected'],
  completed: [],
  rejected: [],
  cancelled: [],
};

export const TERMINAL: OrderStatus[] = ['completed', 'rejected', 'cancelled'];
export const USER_CANCELLABLE: OrderStatus[] = ['submitted', 'quoted', 'awaiting_payment'];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Plain labels for operator-facing screens and logs. */
export const STATUS_LABELS_EN: Record<OrderStatus, string> = {
  submitted: '🕓 New',
  quoted: '💬 Quoted',
  awaiting_payment: '💳 Awaiting payment',
  payment_submitted: '🔎 Receipt sent',
  paid: '⚙️ Paid, to fulfil',
  completed: '✅ Completed',
  rejected: '❌ Rejected',
  cancelled: '🗑 Cancelled',
};
