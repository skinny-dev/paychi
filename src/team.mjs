// People who can sign in at login.html and open the dashboard.
// Phone numbers are not published: the build only ships a SHA-256 hash of
// each normalised number. That keeps them out of plain sight in the page
// source, but a phone number hash can be brute-forced, so real access control
// still needs the backend (see README, "Team login").
export const TEAM = [
  { phone: '+989981851537', name: 'Alireza Khodabakhsh', nameFa: 'علیرضا خدابخش', role: 'Owner' },
];
