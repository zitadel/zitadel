import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UserAvatar } from "./user-avatar";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

vi.mock("@/components/avatar", () => ({
  Avatar: () => null,
}));

describe("UserAvatar", () => {
  afterEach(cleanup);

  test("should give the icon-only accounts link an accessible name", () => {
    const { getByRole } = render(<UserAvatar loginName="john@example.com" showDropdown={true} />);

    const link = getByRole("link", { name: "accounts.switchAccount" });
    expect(link.getAttribute("href")).toMatch(/^\/accounts\?/);
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("should not render the accounts link without the dropdown", () => {
    const { queryByRole } = render(<UserAvatar loginName="john@example.com" showDropdown={false} />);

    expect(queryByRole("link")).toBeNull();
  });
});
