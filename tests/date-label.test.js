import { describe, expect, it } from "vitest";
import { readableDates } from "@/lib/date-label";

describe("readableDates", () => {
  it("shows ISO dates inside free text as readable dates", () => {
    expect(readableDates("computed from the legal rates (decision 2026-10-26)")).toBe("computed from the legal rates (decision Oct 26, 2026)");
    expect(readableDates("Leave (2027-01-08 to 2027-01-09, with pay)")).toBe("Leave (Jan 8, 2027 to Jan 9, 2027, with pay)");
  });
  it("leaves timestamps, longer numbers and empty values alone", () => {
    expect(readableDates("at 2026-10-26T08:00:00Z")).toBe("at 2026-10-26T08:00:00Z");
    expect(readableDates("id 12026-10-261")).toBe("id 12026-10-261");
    expect(readableDates(null)).toBe(null);
    expect(readableDates("")).toBe("");
  });
});
