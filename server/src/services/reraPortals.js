/*
 * Where to search each state's RERA portal for a registration number.
 *
 * A `recipe` names the search box and button found on the portal when it was last checked
 * (Oct 2026). Portals change, so a recipe is a hint: when its selectors are missing, the
 * checker falls back to the AI navigator (or, without an AI key, a simple heuristic).
 * States without an entry start from the authority's home page in reraService.
 *
 *   urls      search pages to try in order (Haryana has one per authority)
 *   domains   hosts the browser may visit; anything else stops the check
 *   recipe    { input, submit?, waitMs? } — no submit means the table filters as you type
 *   captcha   the portal needs a CAPTCHA, so a person has to search it
 */
import { RERA_AUTHORITIES } from './reraService.js';

const PORTALS = {
  MH: {
    urls: ['https://maharera.maharashtra.gov.in/projects-search-result'],
    domains: ['maharera.maharashtra.gov.in', 'www.maharera.maharashtra.gov.in', 'maharerait.maharashtra.gov.in'],
    recipe: { input: '#edit-project-name', submit: '#edit-submit' },
  },
  KA: {
    urls: ['https://rera.karnataka.gov.in/viewAllProjects'],
    domains: ['rera.karnataka.gov.in'],
    recipe: { input: '#regNo2', submit: 'input[name="btn1"]' },
  },
  HR: {
    // 1 = HRERA Panchkula, 2 = HRERA Gurugram. Gurugram numbers mention GGM/GRG.
    urls: ['https://haryanarera.gov.in/admincontrol/registered_projects/2', 'https://haryanarera.gov.in/admincontrol/registered_projects/1'],
    domains: ['haryanarera.gov.in'],
    recipe: { input: '#dt-search-0', waitMs: 2500 },
    order: (number) => (/GGM|GRG|GURU/i.test(number) ? [0, 1] : [1, 0]),
  },
  TG: {
    urls: ['https://rerait.telangana.gov.in/SearchList/Search'],
    domains: ['rerait.telangana.gov.in', 'rera.telangana.gov.in'],
    captcha: true,
  },
  UP: {
    urls: ['https://www.up-rera.in/projects'],
    domains: ['www.up-rera.in', 'up-rera.in'],
  },
};

const overrides = {};

/** Tests point a state at a local fake portal. Pass null to remove. */
export function setPortalOverride(code, config) {
  if (config) overrides[code] = config;
  else delete overrides[code];
}

export function portalFor(code, number = '') {
  const own = overrides[code] || PORTALS[code];
  const authority = RERA_AUTHORITIES[code];
  if (!own && !authority) return null;
  const portal = own || { urls: [authority.url] };
  const urls = portal.order ? portal.order(number).map((i) => portal.urls[i]) : portal.urls;
  const domains = portal.domains || urls.map((u) => new URL(u).hostname);
  return { ...portal, code, urls, domains };
}
