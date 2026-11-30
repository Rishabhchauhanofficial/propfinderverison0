import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { getLocalities, listProperties } from '../api/client.js';
import EmiCalculator, { RangeField } from '../components/tools/EmiCalculator.jsx';
import '../components/tools/tools.css';
import { eligibility, rupees, rupeesInWords } from '../utils/finance.js';
import { formatINR, formatPerSqft } from '../utils/format.js';
import { localityPath } from '../utils/slug.js';

function ToolHero({ crumbs = [], title, children }) {
  return (
    <section className="tool-hero">
      <div className="container">
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          {crumbs.map(([label, to]) => <span key={label}> › {to ? <Link to={to}>{label}</Link> : label}</span>)}
        </nav>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
    </section>
  );
}

const TOOLS = [
  { to: '/home-loans/emi-calculator', icon: '🧮', title: 'EMI calculator', text: 'Monthly EMI, total interest and repayment schedule' },
  { to: '/home-loans', icon: '🏦', title: 'Home loan eligibility', text: 'How much you can borrow on your income' },
  { to: '/property-value-calculator', icon: '📈', title: 'Property value calculator', text: 'Estimate from asking prices in the locality' },
  { to: '/rent-receipt-generator', icon: '🧾', title: 'Rent receipt generator', text: 'Monthly receipts for HRA, ready to print' },
];

function MoreTools({ except }) {
  return (
    <section className="tool-card">
      <h2>More tools</h2>
      <div className="tool-grid">
        {TOOLS.filter((t) => t.to !== except).map((t) => (
          <Link key={t.to} to={t.to} className="tool-tile">
            <span className="tool-tile__icon" aria-hidden="true">{t.icon}</span>
            <strong>{t.title}</strong>
            <span>{t.text}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Faq({ items }) {
  return (
    <div className="qa">
      {items.map(([q, a]) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </div>
  );
}

const faqSchema = (items) => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: items.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});

/* ====================================================================== EMI */

const EMI_FAQ = [
  ['How is the EMI calculated?', 'EMI = P × r × (1 + r)^n / ((1 + r)^n − 1), where P is the loan amount, r the monthly interest rate (annual rate ÷ 12 ÷ 100) and n the number of monthly instalments. Early EMIs are mostly interest; the principal share grows every month.'],
  ['Does a longer tenure save money?', 'A longer tenure lowers the EMI but raises the total interest you pay. Compare the "Total interest" figure for 15, 20 and 25 years before choosing.'],
  ['Will my EMI change if the rate changes?', 'On a floating-rate loan, lenders usually keep the EMI the same and change the tenure when the rate moves, unless you ask them to change the EMI instead.'],
  ['Is the EMI the only cost?', 'No. Processing fees, insurance, stamp duty and registration are paid separately. Banks lend at most 75–90% of the property value, so you also need the down payment.'],
];

export function EmiCalculatorPage() {
  return (
    <>
      <Helmet>
        <title>Home Loan EMI Calculator | nookdoor</title>
        <meta name="description" content="Calculate your home loan EMI, total interest and year-by-year repayment schedule." />
        <link rel="canonical" href={`${window.location.origin}/home-loans/emi-calculator`} />
        <script type="application/ld+json">{JSON.stringify(faqSchema(EMI_FAQ))}</script>
      </Helmet>
      <ToolHero title="Home Loan EMI Calculator" crumbs={[['Home loans', '/home-loans'], ['EMI calculator']]}>
        Move the sliders to see your monthly EMI, the interest over the full tenure and how the loan reduces year by year.
      </ToolHero>
      <div className="container tool-main">
        <section className="tool-card"><EmiCalculator /></section>
        <section className="tool-card">
          <h2>EMI questions</h2>
          <Faq items={EMI_FAQ} />
        </section>
        <MoreTools except="/home-loans/emi-calculator" />
      </div>
    </>
  );
}

/* ====================================================================== home loans */

const LOAN_FAQ = [
  ['How much home loan can I get?', 'Lenders look at how much of your monthly income goes to EMIs (FOIR). Most keep all EMIs, old and new, within 40–60% of net monthly income, and lend at most 75–90% of the property value under RBI rules.'],
  ['What credit score do I need?', 'Most lenders prefer a CIBIL score of 750 or more. A lower score can still get a loan, usually at a higher rate or for a smaller amount.'],
  ['Can I add a co-applicant?', 'Yes. Adding an earning spouse or parent combines incomes, which raises the eligible amount. Co-owners usually have to be co-applicants.'],
  ['Which tax benefits apply?', 'Under the old tax regime, principal repaid counts under Section 80C (up to ₹1.5 lakh a year) and interest on a self-occupied home under Section 24(b) (up to ₹2 lakh a year). Rules change; check with a tax adviser.'],
  ['Fixed or floating rate?', 'Floating rates follow the lender\'s benchmark (often linked to the RBI repo rate) and have no prepayment penalty for individuals. Fixed rates stay the same for a period but usually start higher.'],
];

function Eligibility() {
  const [income, setIncome] = useState(100000);
  const [other, setOther] = useState(0);
  const [rate, setRate] = useState(8.5);
  const [years, setYears] = useState(20);
  const r = eligibility({ income, otherEmis: other, annualRate: rate, years });
  return (
    <div className="emi">
      <div className="emi__inputs">
        <RangeField label="Net monthly income" value={income} onChange={setIncome} min={10000} max={1000000} step={5000} format={(v) => formatINR(v)} suffix="₹" />
        <RangeField label="Existing EMIs per month" value={other} onChange={setOther} min={0} max={500000} step={1000} format={(v) => formatINR(v)} suffix="₹" />
        <RangeField label="Interest rate (p.a.)" value={rate} onChange={setRate} min={5} max={15} step={0.05} suffix="%" />
        <RangeField label="Loan tenure" value={years} onChange={setYears} min={1} max={30} step={1} suffix="yrs" />
      </div>
      <div className="emi__result">
        <span className="emi__label">You may be eligible for about</span>
        <strong className="emi__value">{r.loan > 0 ? formatINR(Math.floor(r.loan / 1e4) * 1e4) : '₹0'}</strong>
        <dl className="emi__totals">
          <div><dt>EMI room (50% of income)</dt><dd>{rupees(income * 0.5)}</dd></div>
          <div><dt>Less existing EMIs</dt><dd>− {rupees(other)}</dd></div>
          <div><dt>EMI for the new loan</dt><dd>{rupees(r.emi)}</dd></div>
        </dl>
        {r.loan > 0 && (
          <p className="emi__note">
            With 20% down, that loan fits a home of about <strong>{formatINR(Math.floor(r.loan / 0.8 / 1e5) * 1e5)}</strong>.{' '}
            <Link to={`/buy?maxPrice=${Math.floor(r.loan / 0.8 / 1e5) * 1e5}`}>See homes in this budget</Link>
          </p>
        )}
      </div>
      <p className="emi__fine">An estimate using a 50% EMI-to-income ratio. Each lender sets its own limit from your credit score, employer, age and the property.</p>
    </div>
  );
}

export function HomeLoansPage() {
  return (
    <>
      <Helmet>
        <title>Home Loans: Eligibility, EMI & Documents | nookdoor</title>
        <meta name="description" content="Check how much home loan you can get, your monthly EMI, the documents banks ask for and the steps from application to disbursal." />
        <link rel="canonical" href={`${window.location.origin}/home-loans`} />
        <script type="application/ld+json">{JSON.stringify(faqSchema(LOAN_FAQ))}</script>
      </Helmet>
      <ToolHero title="Home loans, made clear" crumbs={[['Home loans']]}>
        Work out what you can borrow, what it costs each month and what the bank will ask for, before you talk to a lender.
      </ToolHero>
      <div className="container tool-main">
        <section className="tool-card">
          <h2>How much loan can I get?</h2>
          <Eligibility />
        </section>

        <section className="tool-card">
          <h2>EMI calculator</h2>
          <EmiCalculator />
        </section>

        <section className="tool-card">
          <h2>From application to keys</h2>
          <ol className="steps">
            <li><strong>Check eligibility</strong>Use the calculator above and your credit report (free once a year from each bureau).</li>
            <li><strong>Compare lenders</strong>Look at the rate, processing fee, benchmark (repo-linked or not) and any prepayment terms.</li>
            <li><strong>Sanction</strong>The lender checks income and credit and issues a sanction letter with the amount and rate.</li>
            <li><strong>Property check</strong>Legal and technical teams verify the title, approvals and the property's value.</li>
            <li><strong>Disbursal</strong>Sign the agreement; the money goes to the seller or builder, in stages for under-construction homes.</li>
          </ol>
        </section>

        <section className="tool-card">
          <h2>Documents you'll usually need</h2>
          <div className="checklist">
            <div><h3>Identity & address</h3><ul><li>PAN card</li><li>Aadhaar, passport or voter ID</li><li>Passport-size photos</li></ul></div>
            <div><h3>Salaried</h3><ul><li>Last 3–6 months' salary slips</li><li>Form 16 for 2 years</li><li>6 months' bank statements</li></ul></div>
            <div><h3>Self-employed</h3><ul><li>ITRs with computation for 2–3 years</li><li>Audited P&amp;L and balance sheet</li><li>12 months' bank statements</li></ul></div>
            <div><h3>Property</h3><ul><li>Agreement to sell or allotment letter</li><li>Title chain and approved plan</li><li>RERA registration (new projects) — <Link to="/rera">how to check</Link></li></ul></div>
          </div>
        </section>

        <section className="tool-card">
          <h2>Home loan questions</h2>
          <Faq items={LOAN_FAQ} />
        </section>
        <MoreTools except="/home-loans" />
      </div>
    </>
  );
}

/* ====================================================================== property value */

const quantile = (sorted, q) => {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
};
const TYPES = [['apartment', 'Flat / apartment'], ['builder-floor', 'Builder floor'], ['independent-house', 'Independent house'], ['villa', 'Villa'], ['plot', 'Plot']];
const MIN_COMPS = 3;

export function PropertyValuePage() {
  const [places, setPlaces] = useState([]);
  const [city, setCity] = useState('');
  const [locality, setLocality] = useState('');
  const [type, setType] = useState('apartment');
  const [area, setArea] = useState(1200);
  const [state, setState] = useState({ status: 'idle' });

  useEffect(() => {
    getLocalities().then((d) => setPlaces(Array.isArray(d) ? d : d?.items || [])).catch(() => setPlaces([]));
  }, []);
  const cities = useMemo(() => [...new Set(places.map((p) => p.city))].sort(), [places]);
  const localities = places.filter((p) => p.city === city).map((p) => p.locality).sort();

  async function estimate(e) {
    e.preventDefault();
    if (!city || !locality || !(area > 0)) return;
    setState({ status: 'loading' });
    try {
      // Same type first; widen to every residential type in the locality if that is too few.
      const fetchRates = async (propertyType) => {
        const d = await listProperties({ listingType: 'sale', city, locality, propertyType, limit: 60 });
        return (d.items || []).map((p) => p.pricePerSqft).filter((v) => v > 0).sort((a, b) => a - b);
      };
      let rates = await fetchRates(type);
      let scope = 'same type';
      if (rates.length < MIN_COMPS) {
        rates = await fetchRates('');
        scope = 'all property types';
      }
      if (rates.length < MIN_COMPS) return setState({ status: 'thin', n: rates.length });
      const [p25, p50, p75] = [0.25, 0.5, 0.75].map((q) => quantile(rates, q));
      return setState({ status: 'ready', n: rates.length, scope, p25, p50, p75 });
    } catch {
      return setState({ status: 'error' });
    }
  }

  return (
    <>
      <Helmet>
        <title>Property Value Calculator | nookdoor</title>
        <meta name="description" content="Estimate a property's value from current asking prices of comparable listings in its locality." />
        <link rel="canonical" href={`${window.location.origin}/property-value-calculator`} />
      </Helmet>
      <ToolHero title="Property Value Calculator" crumbs={[['Property value calculator']]}>
        An estimate from the asking prices of comparable listings for sale in the same locality right now.
      </ToolHero>
      <div className="container tool-main">
        <section className="tool-card">
          <form className="form-grid" onSubmit={estimate}>
            <label className="form-field">
              <span className="form-field__label">City</span>
              <select className="select" value={city} onChange={(e) => { setCity(e.target.value); setLocality(''); }} required>
                <option value="">Select city</option>
                {cities.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span className="form-field__label">Locality</span>
              <select className="select" value={locality} onChange={(e) => setLocality(e.target.value)} required disabled={!city}>
                <option value="">Select locality</option>
                {localities.map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span className="form-field__label">Property type</span>
              <select className="select" value={type} onChange={(e) => setType(e.target.value)}>
                {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span className="form-field__label">Area (sq ft)</span>
              <input className="input" type="number" min="100" max="100000" value={area} onChange={(e) => setArea(Number(e.target.value))} required />
            </label>
            <div className="form-field--wide">
              <button type="submit" className="btn btn--primary" disabled={state.status === 'loading'}>{state.status === 'loading' ? 'Estimating…' : 'Estimate value'}</button>
            </div>
          </form>

          {state.status === 'ready' && (
            <div className="emi" style={{ marginTop: '1.5rem' }}>
              <div className="emi__result">
                <span className="emi__label">Estimated value</span>
                <strong className="emi__value">{formatINR(state.p50 * area)}</strong>
                <span className="emi__label">Likely range {formatINR(state.p25 * area)} – {formatINR(state.p75 * area)}</span>
              </div>
              <dl className="emi__totals">
                <div><dt>Median asking rate</dt><dd>{formatPerSqft(Math.round(state.p50))}</dd></div>
                <div><dt>Middle half of listings</dt><dd>{formatPerSqft(Math.round(state.p25))} – {formatPerSqft(Math.round(state.p75))}</dd></div>
                <div><dt>Listings compared</dt><dd>{state.n} ({state.scope})</dd></div>
                <div><dt>Locality guide</dt><dd><Link to={localityPath(city, locality)}>{locality}, {city}</Link></dd></div>
              </dl>
              <p className="emi__fine">Based on asking prices, not registered sale prices. Floor, age, facing, view and condition can move a home's value well outside this range. For a loan or a sale, get a valuation from a registered valuer.</p>
            </div>
          )}
          {state.status === 'thin' && <p className="alert alert--info" style={{ marginTop: '1rem' }}>Only {state.n} comparable listing{state.n === 1 ? '' : 's'} for sale in {locality} right now. We need at least {MIN_COMPS} to give an estimate that means anything.</p>}
          {state.status === 'error' && <p className="alert alert--error" style={{ marginTop: '1rem' }}>Couldn't load comparable listings. Try again.</p>}
        </section>
        <MoreTools except="/property-value-calculator" />
      </div>
    </>
  );
}

/* ====================================================================== rent receipts */

const monthList = (from, to) => {
  const out = [];
  if (!from || !to) return out;
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while ((y < ty || (y === ty && m <= tm)) && out.length < 24) {
    out.push(new Date(y, m - 1, 1));
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
};
const ym = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export function RentReceiptPage() {
  const now = new Date();
  const fyStart = new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1);
  const [f, setF] = useState({ tenant: '', landlord: '', pan: '', address: '', rent: 25000, from: ym(fyStart), to: ym(new Date(now.getFullYear(), now.getMonth(), 1)), mode: 'Bank transfer' });
  const [made, setMade] = useState(false);
  const set = (k) => (e) => { setF((s) => ({ ...s, [k]: e.target.value })); setMade(false); };
  const months = monthList(f.from, f.to);
  const annual = Number(f.rent) * 12;
  const panNeeded = annual > 100000;
  const panOk = !f.pan || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(f.pan.toUpperCase());
  const ready = f.tenant.trim() && f.landlord.trim() && f.address.trim() && Number(f.rent) > 0 && months.length > 0 && panOk;
  const monthName = (d) => d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

  return (
    <>
      <Helmet>
        <title>Rent Receipt Generator for HRA | nookdoor</title>
        <meta name="description" content="Create monthly rent receipts for HRA claims and print them or save them as PDF. Free, nothing is stored." />
        <link rel="canonical" href={`${window.location.origin}/rent-receipt-generator`} />
      </Helmet>
      <ToolHero title="Rent Receipt Generator" crumbs={[['Rent receipt generator']]}>
        Fill in the details once and get a receipt for every month, ready to print or save as PDF for your HRA claim. Nothing you type leaves your browser.
      </ToolHero>
      <div className="container tool-main">
        <section className="tool-card">
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); if (ready) setMade(true); }}>
            <label className="form-field"><span className="form-field__label">Tenant name</span><input className="input" value={f.tenant} onChange={set('tenant')} required /></label>
            <label className="form-field"><span className="form-field__label">Landlord name</span><input className="input" value={f.landlord} onChange={set('landlord')} required /></label>
            <label className="form-field">
              <span className="form-field__label">Monthly rent (₹)</span>
              <input className="input" type="number" min="1" value={f.rent} onChange={set('rent')} required />
            </label>
            <label className="form-field">
              <span className="form-field__label">Landlord PAN {panNeeded ? '(needed: rent is over ₹1 lakh a year)' : '(optional)'}</span>
              <input className="input" value={f.pan} onChange={set('pan')} maxLength={10} placeholder="ABCDE1234F" style={{ textTransform: 'uppercase' }} aria-invalid={!panOk} />
              {!panOk && <span className="form-field__error">PAN is 5 letters, 4 digits, 1 letter.</span>}
            </label>
            <label className="form-field form-field--wide"><span className="form-field__label">Rented property address</span><input className="input" value={f.address} onChange={set('address')} required /></label>
            <label className="form-field"><span className="form-field__label">From month</span><input className="input" type="month" value={f.from} onChange={set('from')} required /></label>
            <label className="form-field"><span className="form-field__label">To month</span><input className="input" type="month" value={f.to} min={f.from} onChange={set('to')} required /></label>
            <label className="form-field">
              <span className="form-field__label">Paid by</span>
              <select className="select" value={f.mode} onChange={set('mode')}>{['Bank transfer', 'UPI', 'Cheque', 'Cash'].map((m) => <option key={m}>{m}</option>)}</select>
            </label>
            <div className="form-field--wide">
              <button type="submit" className="btn btn--primary" disabled={!ready}>Generate {months.length || ''} receipt{months.length === 1 ? '' : 's'}</button>
              {months.length >= 24 && <span className="tiny muted"> Up to 24 months at a time.</span>}
            </div>
          </form>
          {panNeeded && !f.pan && <p className="emi__note" style={{ marginTop: '1rem' }}>Employers ask for the landlord's PAN when rent is more than ₹1,00,000 a year (₹{annual.toLocaleString('en-IN')} here). Without it the HRA claim may be refused.</p>}
        </section>

        {made && (
          <section className="tool-card">
            <div className="hsec__head">
              <h2 style={{ margin: 0 }}>{months.length} receipt{months.length === 1 ? '' : 's'}</h2>
              <button type="button" className="btn btn--primary" onClick={() => window.print()}>Print / Save as PDF</button>
            </div>
            <div className="receipts print-area">
              {months.map((d, i) => (
                <article key={i} className="receipt">
                  <div className="receipt__head"><strong>RENT RECEIPT</strong><span>{monthName(d)}</span></div>
                  <p>
                    Received with thanks from <strong>{f.tenant}</strong> the sum of <strong>{rupees(f.rent)}</strong> (Rupees {rupeesInWords(f.rent)} only) by {f.mode.toLowerCase()} towards the rent of <strong>{f.address}</strong> for the month of <strong>{monthName(d)}</strong>.
                  </p>
                  <div className="receipt__sign">
                    <span>Landlord: <strong>{f.landlord}</strong>{f.pan ? <><br />PAN: {f.pan.toUpperCase()}</> : null}</span>
                    {f.mode === 'Cash' && Number(f.rent) > 5000 && <span className="receipt__stamp">Revenue stamp</span>}
                    <span className="receipt__line">Signature of landlord</span>
                  </div>
                </article>
              ))}
            </div>
            <p className="emi__fine" style={{ marginTop: '.75rem' }}>Cash receipts above ₹5,000 need a revenue stamp signed across by the landlord. Keep proof of payment (bank or UPI statement) with the receipts.</p>
          </section>
        )}
        <MoreTools except="/rent-receipt-generator" />
      </div>
    </>
  );
}

