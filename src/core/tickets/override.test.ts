import { canOverrideStage, overrideCaveats, overrideNeedsReason, overrideTargets } from "./override";

describe("admin status override rules", () => {
  it("is for admins only", () => {
    expect(canOverrideStage("admin")).toBe(true);
    for (const r of ["sales", "operations", "technician", "reviewer"] as const) expect(canOverrideStage(r)).toBe(false);
  });

  it("offers every other stage", () => {
    const t = overrideTargets("onsite");
    expect(t).not.toContain("onsite");
    expect(t).toHaveLength(11);
    expect(t.at(-1)).toBe("lost");
  });

  it("needs a reason only for Lost", () => {
    expect(overrideNeedsReason("lost")).toBe(true);
    expect(overrideNeedsReason("paid")).toBe(false);
  });

  it("names what a jump skips", () => {
    expect(overrideCaveats("lead", "invoicing").join(" ")).toMatch(/signed estimate.*crew booking.*completion report.*review sign-off/);
    expect(overrideCaveats("invoicing", "paid")).toEqual([expect.stringMatching(/money still owing/)]);
    expect(overrideCaveats("invoicing", "scheduled").join(" ")).toMatch(/Open invoices stay open/);
    expect(overrideCaveats("scheduled", "estimating").join(" ")).toMatch(/crew bookings stay/);
    expect(overrideCaveats("lead", "estimating")).toEqual([]);
    expect(overrideCaveats("onsite", "lost")).toEqual(["Bookings and open invoices stay as they are."]);
  });
});
