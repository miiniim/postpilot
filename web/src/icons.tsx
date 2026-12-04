const P = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" } as const;
export const Icon = {
  check: () => <svg {...P}><path d="M20 6 9 17l-5-5" /></svg>,
  cal: () => <svg {...P}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>,
  inbox: () => <svg {...P}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></svg>,
  link: () => <svg {...P}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>,
  gear: () => <svg {...P}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>,
  plus: () => <svg {...P}><path d="M12 5v14M5 12h14" /></svg>,
  x: () => <svg {...P}><path d="M18 6 6 18M6 6l12 12" /></svg>,
  left: () => <svg {...P}><path d="m15 18-6-6 6-6" /></svg>,
  right: () => <svg {...P}><path d="m9 18 6-6-6-6" /></svg>,
  trash: () => <svg {...P}><path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>,
  play: () => <svg {...P} fill="currentColor" stroke="none"><path d="M8 5v14l11-7z" /></svg>,
  layers: () => <svg {...P}><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5M2 12l10 5 10-5" /></svg>,
  ig: () => <svg {...P}><rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" fill="currentColor" /></svg>,
  fb: () => <svg {...P}><path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" /></svg>,
  th: () => <svg {...P}><path d="M16.5 11.2c-.3-2.6-2-4-4.4-4-2 0-3.4 1-4 2.6M12 21c-5 0-8-3.5-8-9s3-9 8-9c4.5 0 7 2.6 7.8 6.3M17 12.4c0 3.3-2 5.1-4.6 5.1-2 0-3.4-1.1-3.4-2.8 0-2 1.9-2.9 4.6-2.9 2.3 0 6.4.6 6.4 4.2 0 2.6-2.2 5-7 5" /></svg>,
};
export const PlatformIcon = ({ p }: { p: string }) => (p === "instagram" ? <Icon.ig /> : p === "facebook" ? <Icon.fb /> : <Icon.th />);
