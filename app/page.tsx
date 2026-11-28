import CurrentParashaRedirect from "@/components/CurrentParashaRedirect";
import { getNavStructure } from "@/lib/content";

export default function HomePage() {
  return <CurrentParashaRedirect nav={getNavStructure()} />;
}
