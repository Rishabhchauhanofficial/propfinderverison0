/*
 * Knowledge base for the assistant (retrieved by keyword, cited in answers).
 * General information only — rules change and vary by state. Each article
 * says so. Review these periodically.
 */
export const KNOWLEDGE = [
  {
    id: 'kb-booking-checklist',
    title: 'What to verify before paying a booking amount',
    keywords: ['booking', 'token', 'advance', 'verify', 'before paying', 'checklist', 'documents', 'due diligence', 'safe'],
    body:
      'Before paying any booking or token amount: (1) confirm the project RERA registration on the state RERA portal and that the registered promoter matches the seller; (2) ask for the title documents, encumbrance certificate and approved building plan and have a property lawyer review them; (3) for ready units, ask for the occupancy/completion certificate; (4) get the carpet area in writing — RERA requires sale by carpet area for registered projects; (5) read the builder–buyer agreement and cancellation/refund terms before paying; (6) pay only by traceable bank transfer to the account named in the agreement, never cash, and get a receipt; (7) for resale, check society NOC and pending dues. This is general guidance, not legal advice.',
  },
  {
    id: 'kb-rera-basics',
    title: 'RERA registration basics',
    keywords: ['rera', 'registration', 'registered', 'approved', 'authority', 'real estate regulatory'],
    body:
      'The Real Estate (Regulation and Development) Act, 2016 requires most new projects to be registered with the RERA authority of the state or union territory where they are located before they are advertised or sold. Each state runs its own portal, so check the authority for the project location. Registration is generally not required where the land is 500 sq m or less or 8 or fewer apartments are planned (states can set lower limits), and for projects completed before the Act took effect. A RERA registration shows the project is registered; it does not prove clear title, quality of construction or full legal compliance. On nookdoor, "RERA registration verified" means a reviewer matched the number and details against the official record.',
  },
  {
    id: 'kb-area-types',
    title: 'Carpet area vs built-up vs super built-up',
    keywords: ['carpet', 'built-up', 'built up', 'super built', 'super area', 'area', 'sq ft', 'loading'],
    body:
      'Carpet area is the usable floor area inside the walls of the unit (RERA defines it to exclude external walls, service shafts and exclusive balconies). Built-up area adds wall thickness and often balconies. Super built-up area also adds a share of common areas such as lobbies and lifts; the difference ("loading") is commonly 20–40%. Compare prices on the same basis — price per sq ft on super built-up looks lower than on carpet area for the same flat.',
  },
  {
    id: 'kb-stamp-duty',
    title: 'Stamp duty and registration charges',
    keywords: ['stamp duty', 'registration charge', 'registration fee', 'circle rate', 'ready reckoner', 'taxes', 'extra cost'],
    body:
      'Stamp duty and registration charges are set by each state and change from time to time; stamp duty is commonly in the 5–7% range of the property value, with concessions in some states for women buyers, and registration fees are usually around 1%. Duty is charged on the higher of the agreement value and the government guidance value (circle rate / ready reckoner rate). Check the current rates on your state’s registration department website before budgeting.',
  },
  {
    id: 'kb-home-loan',
    title: 'Home loan basics and EMI',
    keywords: ['home loan', 'loan', 'emi', 'interest', 'ltv', 'down payment', 'bank', 'mortgage', 'eligibility'],
    body:
      'RBI caps the loan-to-value ratio for housing loans: up to 90% of the property value for loans up to ₹30 lakh, 80% for ₹30–75 lakh, and 75% above ₹75 lakh, so plan the remaining down payment plus stamp duty and registration from savings. EMI = P × r × (1+r)^n / ((1+r)^n − 1), where P is the loan amount, r the monthly interest rate and n the number of months. Interest rates vary by lender and borrower profile; compare offers and the total cost, not only the EMI. Lenders run their own legal and technical checks on the property.',
  },
  {
    id: 'kb-tds',
    title: 'TDS when buying property',
    keywords: ['tds', '194-ia', '194ia', 'tax deducted', 'nri', 'income tax'],
    body:
      'Under Section 194-IA of the Income-tax Act, a buyer of immovable property (other than agricultural land) worth ₹50 lakh or more must deduct TDS at 1% of the consideration and deposit it using Form 26QB. Different rules apply when the seller is a non-resident. Confirm the current rules with a tax professional.',
  },
  {
    id: 'kb-renting',
    title: 'Renting a home: agreements and deposits',
    keywords: ['rent', 'rental agreement', 'lease', 'tenant', 'deposit', 'security deposit', 'landlord', 'police verification', '11 month'],
    body:
      'Many rental agreements run for 11 months to avoid compulsory registration, which applies to leases of 12 months or more under the Registration Act; registration and stamp duty rules vary by state. The Model Tenancy Act, 2021 suggests a security deposit of at most two months’ rent for residential premises, but it applies only where a state has adopted it. Agree in writing on rent, deposit, notice period, lock-in, maintenance and repairs, and complete tenant police verification where your city requires it.',
  },
  {
    id: 'kb-rental-yield',
    title: 'Rental yield and investment maths',
    keywords: ['yield', 'rental yield', 'investment', 'roi', 'return', 'rental income', 'appreciation'],
    body:
      'Gross rental yield = annual rent ÷ purchase price × 100. Net yield also subtracts maintenance, property tax, vacancy months, brokerage and repairs, and is usually 1–1.5 percentage points lower. Residential gross yields in large Indian cities are often around 2–4%. nookdoor estimates rent from comparable rental listings on the platform (asking rents) and shows the sample size; it does not forecast appreciation.',
  },
  {
    id: 'kb-site-visit',
    title: 'Site visit checklist',
    keywords: ['site visit', 'visit', 'inspect', 'inspection', 'what to check', 'viewing'],
    body:
      'On a site visit check: water pressure and supply hours, seepage or damp patches, electrical points and earthing, mobile signal, natural light and ventilation, parking allocation, lift and power backup, the actual commute at peak hours, noise at different times of day, and — for under-construction projects — the construction stage against the schedule shared with RERA. Talk to residents or the society office where possible.',
  },
  {
    id: 'kb-scores',
    title: 'How nookdoor scores work',
    keywords: ['score', 'scoring', 'how do you calculate', 'methodology', 'suitability', 'ai analysis', 'confidence', 'accurate'],
    body:
      'Each property report has separate scores for location, connectivity, amenities, education access, healthcare access, price competitiveness, rental potential and documentation. Locality scores use straight-line distances to facilities from the configured map source; price scores compare asking price per sq ft with comparable active listings; documentation reflects what the lister disclosed and what was verified. Missing data gives no score rather than a guess, and lowers confidence. Scores are estimates, not guarantees. The full methodology is on the /methodology page.',
  },
  {
    id: 'kb-listing-help',
    title: 'How to list a property on nookdoor',
    keywords: ['list my', 'post property', 'sell my', 'rent out', 'add listing', 'publish', 'list property', 'advertise'],
    body:
      'Create an account as an owner, agent or builder, then use "Post property". Add the transaction type, price, built-up and carpet area, exact location (use the map search), photos and amenities. For new projects, add the RERA number and state; our team verifies it against the official portal and you can upload the registration certificate as evidence. You can save a draft, then publish, pause or archive the listing from your dashboard, and use "Draft with AI" to write a factual description.',
  },
  {
    id: 'kb-safety-scams',
    title: 'Avoiding common rental and sale scams',
    keywords: ['scam', 'fraud', 'fake', 'cheat', 'genuine', 'trust', 'army officer', 'pay first'],
    body:
      'Be wary of anyone who asks for a deposit or "visit fee" before you have seen the property, claims to be posted out of town and cannot meet, pressures you to decide immediately, or asks for payment to a personal account that does not match the owner. Verify ownership documents, meet in person and never share OTPs. Report suspicious listings with the "Report" button so moderators can review them.',
  },
  {
    id: 'kb-commercial-vs-residential',
    title: 'Commercial or residential property: which to buy',
    keywords: ['commercial or residential', 'residential or commercial', 'commercial vs', 'vs commercial', 'commercial property', 'shop or flat', 'office or flat', 'which property', 'best investment', 'where to invest'],
    body:
      'Residential property (a flat, house or plot) suits buyers who want a home to live in or a steady, lower-risk investment: home loans are easier (up to 75–90% of the value), tickets start lower, and there is always demand from families. Gross rental yields are usually around 2–4%. Commercial property (shops, offices) usually earns higher rent, often 6–9% gross, with longer leases where tenants may pay for upkeep, but it needs a bigger budget, loans cover less of the price and cost more, vacancies can last months, and GST and higher stamp duty may apply. Choose residential for self-use, stability and easier finance; consider commercial if you want rental income, can hold through vacancies and the location has strong business footfall. This is general information, not financial advice.',
  },
  {
    id: 'kb-agricultural-land',
    title: 'Buying agricultural (farm) land',
    keywords: ['agricultural', 'agriculture', 'farm land', 'farmland', 'farming', 'farm', 'krishi', 'kheti', 'farmhouse', 'farm house'],
    body:
      'Yes, in many cases, but the rules depend on the state, because land is a state subject. Some states, such as Maharashtra and Gujarat, generally allow only agriculturists (people who already farm or own farm land in the state) to buy agricultural land; Karnataka removed this restriction in 2020; Himachal Pradesh and some others restrict buyers from outside the state; many states also cap how much land one family can hold. NRIs and OCIs cannot buy agricultural land, plantations or farmhouses in India (they can inherit them). To build a house or use the land for anything other than farming, it must be converted to non-agricultural use (NA / change of land use) by the district authority. Before buying, check the land records for the state (for example the 7/12 extract in Maharashtra, Khatauni in Uttar Pradesh, Jamabandi in Punjab and Haryana, RTC/Pahani in Karnataka), the title chain for about 30 years, mutation, an encumbrance certificate, boundaries by survey, road access and any tenancy claims. Home loans usually do not cover agricultural land. Confirm the current rules for your state with a local property lawyer. nookdoor does not list agricultural land at the moment; the plots on nookdoor are residential and commercial.',
  },
  {
    id: 'kb-nri',
    title: 'Buying property in India as an NRI or OCI',
    keywords: ['nri', 'oci', 'non resident', 'non-resident', 'abroad', 'overseas', 'foreign citizen', 'living outside india'],
    body:
      'NRIs and OCIs can buy residential and commercial property in India without RBI permission, but not agricultural land, plantations or farmhouses. Pay through normal banking channels: an NRE, NRO or FCNR account or money sent from abroad; cash and foreign currency payments are not allowed. Indian banks give home loans to NRIs. You can register through a power of attorney holder if you cannot travel. When an NRI sells, the buyer must deduct TDS at the higher rates for non-residents. Confirm the details with a tax adviser.',
  },
  {
    id: 'kb-ready-vs-uc',
    title: 'Ready-to-move or under-construction',
    keywords: ['ready to move', 'ready-to-move', 'under construction', 'under-construction', 'new launch', 'pre launch', 'possession', 'gst on flat', 'gst on property'],
    body:
      'Ready-to-move homes cost more but you see exactly what you buy, can move in or rent it out at once, and pay no GST when the occupancy certificate has been issued. Under-construction homes are usually cheaper and payment is spread over the build, but carry delay risk, and GST applies: 5% (1% for affordable homes) on the price excluding land. Check the project’s RERA registration and its promised completion date, the builder’s delivery record, and that payments follow construction stages. If you also pay rent, an EMI plus rent during construction can strain your budget.',
  },
  {
    id: 'kb-registration-process',
    title: 'Property registration and mutation',
    keywords: ['registration process', 'register property', 'sale deed', 'sub registrar', 'sub-registrar', 'mutation', 'khata', 'dakhil kharij', 'e-stamp', 'transfer of property', 'name transfer'],
    body:
      'A sale is completed by registering the sale deed at the sub-registrar office for the property’s area. Steps: draft the sale deed; pay stamp duty (often by e-stamp or online) and the registration fee; book an appointment; buyer, seller and two witnesses attend with ID proofs, PAN and photos; signatures and biometrics are taken and the deed is registered. Afterwards, apply for mutation (also called khata transfer or dakhil kharij) so the municipal or revenue records show you as the owner; this is needed to pay property tax and to sell later. Rates and steps vary by state.',
  },
  {
    id: 'kb-tax-benefits',
    title: 'Tax benefits on a home loan',
    keywords: ['tax benefit', 'tax benefit on home loan', 'home loan tax', 'tax saving', 'section 80c', '80c', 'section 24', '24b', 'deduction', 'income tax home loan', 'tax rebate'],
    body:
      'Under the old tax regime, a home-loan borrower can usually claim the principal repaid under Section 80C (within the overall ₹1.5 lakh limit, which also covers stamp duty and registration in the year paid) and interest up to ₹2 lakh a year for a self-occupied home under Section 24(b). Under the new tax regime these deductions are not available for a self-occupied home; interest on a let-out property can still be set against its rental income. Co-borrowers who are co-owners can each claim their share. Rules change in budgets, so confirm with a tax adviser.',
  },
  {
    id: 'kb-capital-gains',
    title: 'Tax when you sell property (capital gains)',
    keywords: ['capital gain', 'capital gains', 'ltcg', 'stcg', 'tax on selling', 'tax on sale', 'section 54', '54ec', 'indexation', 'selling my property tax'],
    body:
      'Property held for more than 24 months gives long-term capital gains; for sales from 23 July 2024 these are taxed at 12.5% without indexation, and resident individuals and HUFs who bought before that date can choose 20% with indexation if lower. Gains on property held for 24 months or less are added to your income and taxed at your slab rate. You can reduce or avoid long-term gains tax by buying another home (Section 54) or investing in specified bonds within 6 months (Section 54EC), subject to limits. Confirm your case with a tax adviser.',
  },
  {
    id: 'kb-plot-vs-flat',
    title: 'Plot or flat: which to buy',
    keywords: ['plot or flat', 'flat or plot', 'plot vs flat', 'land or flat', 'buy a plot', 'buying a plot', 'plot investment'],
    body:
      'A flat suits buyers who want to live in or rent out soon: it comes with security, amenities and maintenance, and loans are easy, but it ages and the building’s share of value falls over time. A plot gives full control and land usually appreciates better, with lower upkeep, but earns no rent until you build, loans for plots cover less (often up to 70–75%) and need construction within a few years for tax benefits, and encroachment and title risks are higher. For a plot, check the approved layout, land-use zoning, title and road access.',
  },
  {
    id: 'kb-freehold-leasehold',
    title: 'Freehold or leasehold property',
    keywords: ['freehold', 'leasehold', 'lease hold', 'free hold', 'ground rent', '99 year lease'],
    body:
      'Freehold means you own the land and the building outright and can sell, gift or rebuild with fewer approvals. Leasehold means the land belongs to an authority or owner (commonly for 30–99 years) and you own the right to use it: sales may need the lessor’s permission and a transfer fee, and you may pay annual ground rent. Many development-authority plots and flats are leasehold, and some allow conversion to freehold for a fee. Banks lend on both, but check the remaining lease period.',
  },
];

/*
 * How-to guides for nookdoor itself. `links` are internal pages the assistant offers as buttons.
 * Steps must match the real screens; update them when a screen changes.
 */
export const SITE_GUIDES = [
  {
    id: 'guide-360-tour',
    title: 'Add a 360° virtual tour to a listing',
    keywords: ['360', 'virtual tour', 'panorama', 'photo sphere', '3d tour', 'walkthrough'],
    body:
      'Steps: (1) sign in with the account that posted the listing; (2) open Dashboard → My listings and click "360° Tour" on the listing (owners also see a "360° Tour" button on their own property page); (3) click "Add a room" and upload one panorama per room — take it with your phone camera\'s Panorama mode turning a full circle, or upload a 2:1 photo sphere (JPG, PNG or WebP, up to 25 MB); (4) name each room, then click a doorway in a room to place an arrow to the next room; (5) click Publish. Photos that show a phone number are refused, because buyers contact you through nookdoor.',
    links: [{ label: 'Open my listings', href: '/dashboard' }],
  },
  {
    id: 'guide-post-property',
    title: 'Post a property for sale or rent',
    keywords: ['post property', 'post a property', 'list my', 'list property', 'sell my', 'rent out', 'add listing', 'advertise', 'post ad', 'post free'],
    body:
      'Posting is free. Steps: (1) sign in or create an account; if your account is a buyer or tenant account, the Post property page lets you switch to owner, agent or builder; (2) click "Post property" and choose sale or rent; (3) add the price, built-up and carpet area, bedrooms, and the exact location using the map search; (4) add photos (photos showing phone numbers are refused) and amenities; (5) for new projects add the RERA number and state, and upload the registration certificate if you have it; (6) publish, or save a draft. You can use "Draft with AI" to write a factual description. Pause, edit or mark it sold from your dashboard.',
    links: [{ label: 'Post a property', href: '/post' }],
  },
  {
    id: 'guide-edit-listing',
    title: 'Edit, pause or mark a listing sold',
    keywords: ['edit listing', 'edit my', 'change price', 'update listing', 'pause', 'mark sold', 'mark rented', 'delete listing', 'remove listing', 'archive'],
    body:
      'Open Dashboard → My listings. Each listing has buttons to edit the details and photos, pause it (hidden from search but kept), mark it sold or rented, or archive it. Changes to price or photos show on the listing straight away.',
    links: [{ label: 'Open dashboard', href: '/dashboard' }],
  },
  {
    id: 'guide-leads',
    title: 'See enquiries and leads on your listings',
    keywords: ['leads', 'enquiries', 'inquiries', 'who contacted', 'buyer contact', 'responses', 'views on my'],
    body:
      'Every enquiry and site-visit request on your listings appears in Dashboard → Leads, with the buyer\'s name, the listing and the requirements they shared. You can update each lead\'s status. Dashboard → Activity shows views on your listings (your own visits are excluded).',
    links: [{ label: 'Open dashboard', href: '/dashboard' }],
  },
  {
    id: 'guide-contact-lister',
    title: 'Contact an owner or agent, or book a site visit',
    keywords: ['contact owner', 'contact agent', 'contact the', 'phone number', 'call owner', 'get number', 'book visit', 'site visit request', 'talk to owner'],
    body:
      'Open the property and use the Contact form on the page (or ask me to "arrange a site visit" while you are on that property). Your request goes to the lister as a lead and they reach out to you. You need to be signed in to send a request. nookdoor never asks for a visit fee or token money.',
    links: [{ label: 'Browse properties to buy', href: '/buy' }],
  },
  {
    id: 'guide-shortlist',
    title: 'Save, shortlist and compare properties',
    keywords: ['save property', 'save a property', 'save a home', 'save listing', 'save a listing', 'shortlist', 'favourite', 'favorite', 'wishlist', 'heart', 'saved', 'compare', 'side by side', 'saved search', 'alert'],
    body:
      'Click the heart on any listing to save it; your saved homes and saved searches are on the Saved page (sign-in needed so they follow you across devices). Click the ⇄ compare button on up to 4 listings and open Compare to see price, area, price per sq ft, RERA status and nearby facilities side by side.',
    links: [{ label: 'Saved', href: '/saved' }, { label: 'Compare', href: '/compare' }],
  },
  {
    id: 'guide-emi',
    title: 'EMI calculator and home loan eligibility',
    keywords: ['emi calculator', 'calculate emi', 'loan calculator', 'home loan', 'loan eligibility', 'how much loan'],
    body:
      'The EMI calculator shows your monthly EMI, total interest and a year-by-year repayment table; for-sale property pages have it built in with the price filled in. The Home loans page checks how much loan your income supports, and lists the documents banks ask for. You can also ask me directly, e.g. "EMI for a ₹50 lakh loan at 8.5% for 20 years".',
    links: [{ label: 'EMI calculator', href: '/home-loans/emi-calculator' }, { label: 'Home loan eligibility', href: '/home-loans' }],
  },
  {
    id: 'guide-tools',
    title: 'Property value calculator and rent receipts',
    keywords: ['rent receipt', 'hra', 'receipt', 'property value', 'valuation', 'value calculator', 'how much is my', 'worth of my'],
    body:
      'The Property value calculator estimates a value range from the asking prices of comparable listings in the same locality (it needs at least 3 comparables). The Rent receipt generator makes one receipt per month for HRA claims, with the amount in words and a revenue-stamp box for cash payments; print or save it as PDF. Nothing you type is stored.',
    links: [{ label: 'Property value calculator', href: '/property-value-calculator' }, { label: 'Rent receipt generator', href: '/rent-receipt-generator' }],
  },
  {
    id: 'guide-reports',
    title: 'Property reports, scores and RERA status on nookdoor',
    keywords: ['report', 'intelligence report', 'score', 'rera status', 'verified badge', 'checked by nookdoor', 'price insight'],
    body:
      'Every property page has a report: price per sq ft against comparable listings, nearby schools, hospitals and metro from map data, rental-yield estimate for sale listings, documentation score and RERA status. "RERA registration verified" means our team matched the number with the official record; "Checked by nookdoor" means a reviewer checked the listing details.',
    links: [{ label: 'How scores work', href: '/methodology' }, { label: 'RERA guide', href: '/rera' }],
  },
  {
    id: 'guide-account',
    title: 'Account, sign-in and password',
    keywords: ['sign in', 'login', 'log in', 'sign up', 'register', 'create account', 'forgot password', 'reset password', 'change password', 'profile', 'change role'],
    body:
      'Create an account from Login → Create account and pick buyer, tenant, owner, agent or builder. Forgot your password? Use "Forgot password" on the sign-in page. Change your name, phone, role or password from Profile.',
    links: [{ label: 'Profile', href: '/profile' }],
  },
  {
    id: 'guide-report-listing',
    title: 'Report a suspicious listing or get support',
    keywords: ['report listing', 'fake listing', 'complaint', 'support', 'help desk', 'customer care', 'contact nookdoor', 'contact us'],
    body:
      'Use the "Report" button on a listing to flag wrong details or a suspected scam; moderators review every report. For anything else, write to us from the Contact page.',
    links: [{ label: 'Contact & support', href: '/contact' }],
  },
];

const tokenize = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);

/** Small keyword retriever over articles and site guides: phrase hits on keywords weigh most, then word overlap. */
export function searchKnowledge(query, limit = 2) {
  const q = String(query || '').toLowerCase();
  const words = new Set(tokenize(q));
  return [...KNOWLEDGE, ...SITE_GUIDES.map((g) => ({ ...g, guide: true }))].map((a) => {
    let score = 0;
    for (const k of a.keywords) if (q.includes(k)) score += 3;
    for (const w of tokenize(a.title)) if (words.has(w)) score += 1;
    return { a, score };
  })
    .filter((r) => r.score >= 3)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map((r) => r.a);
}
