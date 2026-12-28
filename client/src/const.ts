export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

/**
 * Start authentication at the same-origin server entry point. Provider selection,
 * callback URLs, and CSRF cookies stay server-side; returnTo is constrained by
 * the server to a local path.
 */
export const startLogin = () => {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.href = `/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
};
