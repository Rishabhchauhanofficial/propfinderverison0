import { useEffect, useState } from 'react';
import { getExplore } from '../api/client.js';

/*
 * Places, localities, projects and fresh listings near the visitor's approximate location
 * (worked out by the server from the network: no permission prompt). Loaded once per tab and
 * kept for 10 minutes in sessionStorage so every page shares one request.
 */
const KEY = 'pf.explore.v1';
const TTL_MS = 10 * 60 * 1000;
let pending = null;

function cached() {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return v && v.at > Date.now() - TTL_MS ? v.data : null;
  } catch {
    return null;
  }
}

export function loadExplore() {
  const hit = cached();
  if (hit) return Promise.resolve(hit);
  if (!pending) {
    pending = getExplore()
      .then((data) => {
        try {
          sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data }));
        } catch {
          /* storage blocked: fine, just not shared */
        }
        return data;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** null while loading or if it failed; otherwise { here, near, cities, localities, projects, fresh }. */
export function useExplore() {
  const [data, setData] = useState(cached);
  useEffect(() => {
    if (data) return undefined;
    let live = true;
    loadExplore()
      .then((d) => live && setData(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [data]);
  return data;
}
