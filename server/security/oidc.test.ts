import { describe, expect, it } from "vitest";
import { openIdForSubject } from "../_core/oidc";

describe("OIDC canonical identities", () => {
  it("scopes subject identifiers to the issuer", () => {
    const first = openIdForSubject("shared-subject", "https://issuer-one.invalid");
    const second = openIdForSubject("shared-subject", "https://issuer-two.invalid");
    expect(first).not.toBe(second);
    expect(first).toMatch(/^oidc_[a-f0-9]{59}$/);
    expect(second).toMatch(/^oidc_[a-f0-9]{59}$/);
  });

  it("uses a stable canonical identity for the same issuer and subject", () => {
    expect(openIdForSubject("subject", "https://issuer.invalid")).toBe(openIdForSubject("subject", "https://issuer.invalid"));
  });
});
