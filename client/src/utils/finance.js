/*
 * Home-loan maths (reducing balance, monthly rests — how Indian lenders quote EMIs).
 * Rates are whatever the user types; nothing here is a lender's offer.
 */

/** Monthly EMI for a loan of `principal` at `annualRate` % for `months`. */
export function emi(principal, annualRate, months) {
  const p = Number(principal) || 0;
  const n = Math.max(1, Math.round(Number(months) || 0));
  const r = (Number(annualRate) || 0) / 1200;
  if (p <= 0) return 0;
  if (r === 0) return p / n;
  const f = (1 + r) ** n;
  return (p * r * f) / (f - 1);
}

/** The loan an EMI of `monthly` pays off at `annualRate` % in `months` (inverse of emi). */
export function loanForEmi(monthly, annualRate, months) {
  const m = Number(monthly) || 0;
  const n = Math.max(1, Math.round(Number(months) || 0));
  const r = (Number(annualRate) || 0) / 1200;
  if (m <= 0) return 0;
  if (r === 0) return m * n;
  return (m * ((1 + r) ** n - 1)) / (r * (1 + r) ** n);
}

/** Totals plus a year-by-year schedule: [{ year, principal, interest, balance }]. */
export function amortize(principal, annualRate, months) {
  const p = Number(principal) || 0;
  const n = Math.max(1, Math.round(Number(months) || 0));
  const r = (Number(annualRate) || 0) / 1200;
  const monthly = emi(p, annualRate, n);
  const years = [];
  let balance = p;
  for (let i = 0; i < n && balance > 0.5; i += 1) {
    const interest = balance * r;
    const paid = Math.min(monthly - interest, balance);
    balance -= paid;
    const y = Math.floor(i / 12);
    years[y] ||= { year: y + 1, principal: 0, interest: 0, balance: 0 };
    years[y].principal += paid;
    years[y].interest += interest;
    years[y].balance = Math.max(0, balance);
  }
  const totalInterest = years.reduce((s, y) => s + y.interest, 0);
  return { emi: monthly, totalInterest, totalPayment: p + totalInterest, years };
}

/*
 * RBI loan-to-value caps for housing loans: up to ₹30 lakh → 90%, ₹30–75 lakh → 80%, above → 75%.
 * Stamp duty and registration are not financed, so the buyer pays those on top of the down payment.
 */
export function maxLtv(price) {
  const p = Number(price) || 0;
  if (p <= 30e5) return 0.9;
  if (p <= 75e5) return 0.8;
  return 0.75;
}

/**
 * Rough eligibility. Lenders usually cap all EMIs at 40–60% of net monthly income (FOIR);
 * 50% is a common middle. Returns the EMI room and the loan it supports.
 */
export function eligibility({ income, otherEmis = 0, annualRate, years, foir = 0.5 }) {
  const room = Math.max(0, (Number(income) || 0) * foir - (Number(otherEmis) || 0));
  return { emi: room, loan: loanForEmi(room, annualRate, (Number(years) || 0) * 12) };
}

/** ₹ with Indian grouping and no decimals: 1234567 → "₹12,34,567". */
export const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

/** Indian words for whole rupees, for receipts: 25000 → "Twenty Five Thousand". */
export function rupeesInWords(amount) {
  const n = Math.round(Number(amount) || 0);
  if (n === 0) return 'Zero';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x) => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ` ${ones[x % 10]}` : ''}`);
  const three = (x) => [x >= 100 ? `${ones[Math.floor(x / 100)]} Hundred` : '', two(x % 100)].filter(Boolean).join(' ');
  const parts = [];
  const crore = Math.floor(n / 1e7);
  const lakh = Math.floor((n % 1e7) / 1e5);
  const thousand = Math.floor((n % 1e5) / 1e3);
  const rest = n % 1e3;
  if (crore) parts.push(`${crore >= 100 ? rupeesInWords(crore) : two(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (rest) parts.push(three(rest));
  return parts.join(' ');
}
