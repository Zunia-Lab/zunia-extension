import { describe, expect, it } from "vitest";
import { shortAddressesIn } from "../format";

describe("addresses inside a history subtitle", () => {
  it("shortens a plain bech32 address", () => {
    expect(shortAddressesIn("to osmo1qyqszqgpqyqszqgpqyqszqgpqyqszqgpk3m9x2")).toBe("to osmo1qyqszqg…k3m9x2");
  });

  it("shortens an address whose prefix has an underscore, and keeps what follows", () => {
    expect(shortAddressesIn("on addr_safro1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpk3m9x2 via Skip")).toBe(
      "on addr_safro1q…k3m9x2 via Skip",
    );
  });

  it("leaves words, pool numbers and short strings alone", () => {
    expect(shortAddressesIn("via Skip Go")).toBe("via Skip Go");
    expect(shortAddressesIn("pool #1464")).toBe("pool #1464");
  });
});
