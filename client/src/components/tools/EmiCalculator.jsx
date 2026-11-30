import { useMemo, useState } from 'react';
import { amortize, maxLtv, rupees } from '../../utils/finance.js';
import { formatINR } from '../../utils/format.js';
import './tools.css';

/** A slider with a typed value beside it; both stay within [min, max]. */
export function RangeField({ label, value, onChange, min, max, step, format, suffix }) {
  const clamp = (v) => Math.min(max, Math.max(min, Number(v) || 0));
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="rf">
      <span className="rf__top">
        <span className="rf__label">{label}</span>
        <span className="rf__box">
          <input type="number" inputMode="decimal" value={value} min={min} max={max} step={step} onChange={(e) => onChange(e.target.value === '' ? min : Number(e.target.value))} onBlur={(e) => onChange(clamp(e.target.value))} aria-label={label} />
          {suffix && <span className="rf__suffix">{suffix}</span>}
        </span>
      </span>
      <input type="range" className="rf__range" min={min} max={max} step={step} value={clamp(value)} onChange={(e) => onChange(Number(e.target.value))} style={{ '--pct': `${pct}%` }} aria-hidden="true" tabIndex={-1} />
      <span className="rf__ends"><span>{format ? format(min) : min}</span><span>{format ? format(max) : max}</span></span>
    </label>
  );
}

/** Principal vs interest ring. */
export function Donut({ a, b, labelA, labelB }) {
  const total = a + b || 1;
  const r = 52;
  const c = 2 * Math.PI * r;
  const share = a / total;
  return (
    <div className="donut">
      <svg viewBox="0 0 140 140" role="img" aria-label={`${labelA} ${Math.round(share * 100)}%, ${labelB} ${Math.round((1 - share) * 100)}%`}>
        <circle cx="70" cy="70" r={r} fill="none" stroke="var(--t-b)" strokeWidth="18" />
        <circle cx="70" cy="70" r={r} fill="none" stroke="var(--t-a)" strokeWidth="18" strokeDasharray={`${share * c} ${c}`} transform="rotate(-90 70 70)" />
      </svg>
      <ul className="donut__legend">
        <li><i style={{ background: 'var(--t-a)' }} />{labelA}<strong>{Math.round(share * 100)}%</strong></li>
        <li><i style={{ background: 'var(--t-b)' }} />{labelB}<strong>{Math.round((1 - share) * 100)}%</strong></li>
      </ul>
    </div>
  );
}

/**
 * EMI calculator. With `price` (a listing's asking price) it starts from the largest loan RBI's
 * loan-to-value rule allows for that price and shows the down payment.
 */
export default function EmiCalculator({ price = 0, compact = false, defaultRate = 8.5 }) {
  const startLoan = price ? Math.max(1e5, Math.floor((price * maxLtv(price)) / 1e5) * 1e5) : 50e5;
  const [loan, setLoan] = useState(startLoan);
  const [rate, setRate] = useState(defaultRate);
  const [years, setYears] = useState(20);
  const [showTable, setShowTable] = useState(false);

  const maxLoan = price ? Math.max(1e5, Math.round(price * maxLtv(price))) : 10e7;
  const r = useMemo(() => amortize(Math.min(loan, maxLoan), rate, years * 12), [loan, maxLoan, rate, years]);
  const principal = Math.min(loan, maxLoan);

  return (
    <div className={`emi${compact ? ' emi--compact' : ''}`}>
      <div className="emi__inputs">
        <RangeField label="Loan amount" value={loan} onChange={setLoan} min={1e5} max={maxLoan} step={50000} format={(v) => formatINR(v)} suffix="₹" />
        <RangeField label="Interest rate (p.a.)" value={rate} onChange={setRate} min={5} max={15} step={0.05} suffix="%" />
        <RangeField label="Loan tenure" value={years} onChange={setYears} min={1} max={30} step={1} suffix="yrs" />
        {price > 0 && (
          <p className="emi__note">
            Price {formatINR(price)} · down payment at least <strong>{formatINR(price - principal)}</strong> ({Math.round((1 - principal / price) * 100)}%). Banks lend up to {Math.round(maxLtv(price) * 100)}% of the value for this price band; stamp duty and registration are extra.
          </p>
        )}
      </div>

      <div className="emi__result">
        <span className="emi__label">Monthly EMI</span>
        <strong className="emi__value">{rupees(r.emi)}</strong>
        <Donut a={principal} b={r.totalInterest} labelA="Principal" labelB="Interest" />
        <dl className="emi__totals">
          <div><dt>Principal</dt><dd>{rupees(principal)}</dd></div>
          <div><dt>Total interest</dt><dd>{rupees(r.totalInterest)}</dd></div>
          <div><dt>Total payable</dt><dd>{rupees(r.totalPayment)}</dd></div>
        </dl>
      </div>

      <div className="emi__schedule">
        <button type="button" className="link-btn" aria-expanded={showTable} onClick={() => setShowTable((s) => !s)}>
          {showTable ? 'Hide' : 'Show'} year-by-year repayment
        </button>
        {showTable && (
          <div className="table-wrap">
            <table className="emi__table">
              <thead><tr><th>Year</th><th>Principal paid</th><th>Interest paid</th><th>Balance</th></tr></thead>
              <tbody>
                {r.years.map((y) => (
                  <tr key={y.year}><td>{y.year}</td><td>{rupees(y.principal)}</td><td>{rupees(y.interest)}</td><td>{rupees(y.balance)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="emi__fine">Reducing-balance EMI with monthly rests. The rate is an example: use the rate your lender offers you. Processing fees and insurance are not included.</p>
    </div>
  );
}
