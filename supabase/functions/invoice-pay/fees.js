// The Razorpay fee sums. All money is in paise (whole numbers), so there are no rounding surprises.

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);

// What Razorpay keeps out of every rupee paid: its fee plus GST on that fee. 2% + 18% GST = 2.36%.
export const costRate = (m) => (Number(m.fee_percent) / 100) * (1 + Number(m.gst_percent) / 100);

// ---------- optional: the fee built into the invoice prices ----------
// Off unless ticked on the invoice. Never use it together with Razorpay's Customer Fee Bearer, which adds
// the fee at checkout: the client would pay it twice.

// The price the client sees for a price you want to keep. Rounded up to a whole rupee, so you never end up short.
export const priceWithFee = (paise, rate) => paise > 0 && rate > 0 ? Math.ceil(paise / (1 - rate) / 100 - 1e-9) * 100 : paise;
// What reaches you from a payment, if Razorpay charges this rate.
export const received = (paise, rate) => paise - Math.round(paise * rate);

// ---------- not in use yet: a separate fee for each way of paying ----------
// Kept, with the payment_methods table, for when Razorpay turns on Dynamic Convenience Fees.

// Indian rules don't allow the fee to be passed on for UPI or debit cards (the database refuses it too).
export const NO_FEE = ['upi', 'debit', 'intl_debit', 'emi_debit'];

// What the client pays with this method, and what reaches the business.
// Razorpay takes its percentage from the whole payment, including the added fee, so adding
// a plain 2.36% would leave you slightly short. Dividing by (1 - rate) covers it exactly.
export function quote(basePaise, m) {
  const rate = costRate(m);
  const total = m.pass_on ? Math.round(basePaise / (1 - rate)) : basePaise;
  const cost = Math.round(total * rate);
  return { base: basePaise, fee: total - basePaise, total, cost, youGet: total - cost };
}

// The extra as a percentage of the invoice, for display, e.g. "2.42%".
export const addedPercent = (m) => (m.pass_on ? (1 / (1 - costRate(m)) - 1) * 100 : 0);
