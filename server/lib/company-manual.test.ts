import { describe, expect, it } from "vitest";
import { retrieveManualSources, type ManualDocument } from "./company-manual";

const clientDoc: ManualDocument = {
  id: "internal-1",
  title: "Política de vacaciones y permisos",
  category: "RR. HH.",
  summary: "Cómo solicitar vacaciones y días personales en la empresa.",
  url: null,
  retrievedAt: "2026-12-02",
  keywords: "vacaciones permisos rr hh ausencias",
  content: "Las vacaciones se solicitan con 15 días de anticipación al equipo de talento humano.",
  visibility: "private",
  kind: "document",
};

describe("retrieveManualSources white-label isolation", () => {
  it("returns built-in UNITEC docs when includePublicManual is true", () => {
    const results = retrieveManualSources("¿Qué es FOB y CIF?", 3, [], true);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.id).toBe("incoterms-business");
  });

  it("returns zero UNITEC docs when includePublicManual is false", () => {
    const results = retrieveManualSources("¿Qué es FOB y CIF?", 3, [clientDoc], false);
    expect(results).toEqual([]);
  });

  it("still retrieves client-published internal docs when includePublicManual is false", () => {
    const results = retrieveManualSources("¿Cómo pido vacaciones?", 3, [clientDoc], false);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe("internal-1");
  });
});
