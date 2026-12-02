import { useEffect } from "react";
import { trpc } from "@/providers/trpc";

const DEFAULT_APP_NAME = "Unitec Familia";
const DEFAULT_COMPANY_NAME = "UNITEC USA Design";

export function useBrand() {
  const query = trpc.auth.publicConfig.useQuery(undefined, {
    staleTime: Infinity,
  });
  const appName = query.data?.appName || DEFAULT_APP_NAME;
  const companyName = query.data?.companyName || DEFAULT_COMPANY_NAME;
  const appTagline =
    query.data?.appTagline ||
    `La comunidad privada de los colaboradores de ${companyName}.`;
  const allowedDomains = query.data?.allowedDomains ?? [];
  const signupMode = query.data?.signupMode ?? "open";
  const hasPublicManual = query.data?.hasPublicManual ?? true;

  useEffect(() => {
    if (query.data?.appName) {
      document.title = query.data.appName;
    }
  }, [query.data?.appName]);

  return {
    appName,
    companyName,
    appTagline,
    allowedDomains,
    signupMode,
    hasPublicManual,
    isLoading: query.isLoading,
  };
}
