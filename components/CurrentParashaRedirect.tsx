"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getCurrentParashot } from "@/lib/currentParasha";
import type { NavBook } from "@/lib/types";

export default function CurrentParashaRedirect({ nav }: { nav: NavBook[] }) {
  const router = useRouter();
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const [parasha] = getCurrentParashot(new Date(), nav);
      if (!parasha) throw new Error("Hebcal returned an empty reading");
      if (!parasha.available) {
        setError(`Az aktuális hetiszakasz (${parasha.name}) tartalma még nem érhető el. Válassz másikat a menüből.`);
        return;
      }
      router.replace(`/${encodeURIComponent(parasha.slug)}`);
    } catch (error) {
      console.error("Nem sikerült meghatározni az aktuális hetiszakaszt:", error);
      setError("Az aktuális hetiszakaszt nem sikerült meghatározni. Válassz egyet a menüből.");
    }
  }, [nav, router]);

  return (
    <main className="content">
      {error ? <p role="alert">{error}</p> : <p role="status">Az aktuális hetiszakasz megnyitása…</p>}
      <noscript>A hetiszakasz automatikus megnyitásához JavaScript szükséges.</noscript>
    </main>
  );
}
