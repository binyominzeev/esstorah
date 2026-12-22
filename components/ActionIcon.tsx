import type { ReactNode } from "react";

const paths: Record<string, ReactNode> = {
  login: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3h-6" /></>,
  logout: <><path d="M14 17l5-5-5-5M19 12H9" /><path d="M12 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h6" /></>,
  bookmark: <path d="M6 3h12v18l-6-4-6 4z" />,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5m4-1v5l3 2" /></>,
  upload: <><path d="M12 16V4m-4 4 4-4 4 4" /><path d="M4 16v4h16v-4" /></>,
  translate: <><path d="M3 6h12M9 3v3c0 5-2 8-6 10m3-7c1 3 4 5 7 6" /><path d="m13 21 4-10 4 10m-7-3h6" /></>,
};

export default function ActionIcon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
