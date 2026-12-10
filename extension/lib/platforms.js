import { hostMatches } from './sites.js';

export const PLATFORMS = {
  x: {
    label: 'X',
    home: 'https://x.com/home',
    login: 'https://x.com/i/flow/login',
    authDomains: ['x.com', 'twitter.com'],
    authCookie: 'auth_token',
  },
  threads: {
    label: 'Threads',
    home: 'https://www.threads.com/',
    login: 'https://www.threads.com/login',
    authDomains: ['threads.com', 'threads.net'],
    authCookie: 'sessionid',
  },
};

export const PLATFORM_IDS = Object.keys(PLATFORMS);
export const AUTH_COOKIES = PLATFORM_IDS.map(id => PLATFORMS[id].authCookie);

export const platformLabel = id => PLATFORMS[id]?.label;

export const platformForHost = host => PLATFORM_IDS.find(id => PLATFORMS[id].authDomains.some(d => hostMatches(host, d))) || null;
